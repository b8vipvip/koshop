package service

import(
    "fmt"
    "sync"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/testsupport"
    "github.com/shopspring/decimal"
)

type callbackRaceResult struct{ changed bool; err error }

func runCallbackRace(t *testing.T,n int,call func(int)callbackRaceResult)int{
    t.Helper()
    var ready sync.WaitGroup
    ready.Add(n)
    start:=make(chan struct{})
    results:=make(chan callbackRaceResult,n)
    for i:=0;i<n;i++{go func(i int){ready.Done();<-start;results<-call(i)}(i)}
    ready.Wait();close(start)
    winners:=0
    for i:=0;i<n;i++{r:=<-results;if r.err!=nil{t.Errorf("callback transaction failed: %v",r.err)}else if r.changed{winners++}}
    return winners
}

func TestCIPostgresPaymentCallbackSingleTerminalTransition(t *testing.T){
    for _,n:=range []int{8,16}{
        t.Run(fmt.Sprintf("callers-%d",n),func(t *testing.T){
            db:=testsupport.OpenIsolatedPostgres(t,&models.User{},&models.Order{},&models.OrderItem{},&models.Fulfillment{},&models.Product{},&models.ProductSKU{},&models.WalletAccount{},&models.WalletTransaction{},&models.WalletRechargeOrder{},&models.PaymentChannel{},&models.Payment{})
            user:=&models.User{ID:1,Email:"ci-callback@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
            if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
            orders:=repository.NewOrderRepository(db)
            wallets:=repository.NewWalletRepository(db)
            walletSvc:=NewWalletService(wallets,orders,repository.NewOrderRefundRecordRepository(db),repository.NewUserRepository(db),nil,nil)
            svc:=NewPaymentService(PaymentServiceOptions{OrderRepo:orders,ProductRepo:repository.NewProductRepository(db),ProductSKURepo:repository.NewProductSKURepository(db),PaymentRepo:repository.NewPaymentRepository(db),ChannelRepo:repository.NewPaymentChannelRepository(db),WalletRepo:wallets,WalletService:walletSvc})
            payment,recharge:=createWalletRechargeFixture(t,db,constants.PaymentStatusPending,constants.WalletRechargeStatusPending)
            original:=*payment
            success:=buildWalletRechargeCallbackInput(payment,recharge,constants.PaymentStatusSuccess,"ci-recharge-success")
            winners:=runCallbackRace(t,n,func(i int)callbackRaceResult{
                stale:=original
                _,changed,err:=svc.applyWalletRechargePaymentUpdate(&stale,constants.PaymentStatusSuccess,success,time.Now())
                return callbackRaceResult{changed,err}
            })
            if winners!=1{t.Fatalf("recharge financial transition winners=%d",winners)}
            late:=buildWalletRechargeCallbackInput(payment,recharge,constants.PaymentStatusFailed,"ci-recharge-failure")
            if winners:=runCallbackRace(t,n,func(i int)callbackRaceResult{
                stale:=original
                input:=late;if i%2==0{input=success}
                current,changed,err:=svc.applyWalletRechargePaymentUpdate(&stale,input.Status,input,time.Now())
                if err==nil&&(current==nil||current.Status!=constants.PaymentStatusSuccess){err=fmt.Errorf("terminal recharge regressed")}
                return callbackRaceResult{changed,err}
            });winners!=0{t.Fatal("late/duplicate callback caused another credit")}
            assertWalletRechargeSuccessState(t,db,payment.ID,recharge.ID,user.ID,recharge.Amount.Decimal)
            var ledger int64
            if err:=db.Model(&models.WalletTransaction{}).Where("user_id = ?",user.ID).Count(&ledger).Error;err!=nil||ledger!=1{t.Fatalf("recharge credit count=%d err=%v",ledger,err)}
            amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(10))
            order:=&models.Order{UserID:user.ID,OrderNo:"ci-payment",Status:constants.OrderStatusPendingPayment,Currency:"CNY",TotalAmount:amount,OriginalAmount:amount,OnlinePaidAmount:amount}
            if err:=orders.Create(order,nil);err!=nil{t.Fatal(err)}
            pay:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:amount,Currency:"CNY",Status:constants.PaymentStatusPending}
            if err:=db.Create(pay).Error;err!=nil{t.Fatal(err)}
            stalePay,staleOrder:=*pay,*order
            receipt:=PaymentCallbackInput{PaymentID:pay.ID,OrderNo:order.OrderNo,ChannelID:pay.ChannelID,Status:constants.PaymentStatusSuccess,Amount:amount,Currency:"CNY"}
            winners=runCallbackRace(t,n,func(i int)callbackRaceResult{
                p,o:=stalePay,staleOrder
                current,changed,err:=svc.applyPaymentUpdate(&p,&o,receipt.Status,receipt,time.Now())
                if err==nil&&(current==nil||current.Status!=constants.PaymentStatusSuccess){err=fmt.Errorf("order payment not successful")}
                return callbackRaceResult{changed,err}
            })
            if winners!=1{t.Fatalf("order paid transition winners=%d",winners)}
            if winners:=runCallbackRace(t,n,func(i int)callbackRaceResult{
                p,o:=stalePay,staleOrder
                input:=receipt;if i%2==0{input.Status=constants.PaymentStatusFailed}
                current,changed,err:=svc.applyPaymentUpdate(&p,&o,input.Status,input,time.Now())
                if err==nil&&(current==nil||current.Status!=constants.PaymentStatusSuccess){err=fmt.Errorf("terminal order regressed")}
                return callbackRaceResult{changed,err}
            });winners!=0{t.Fatal("late/duplicate callback caused another order paid transition")}
            var saved models.Order
            if err:=db.First(&saved,order.ID).Error;err!=nil||saved.Status!=constants.OrderStatusPaid{t.Fatal("durable order terminal status regressed")}
            // Concurrent distinct external attempts for the same pending order:
            // one accounts for the order; every other observed receipt is held.
            second:=&models.Order{UserID:user.ID,OrderNo:"ci-distinct-payment",Status:constants.OrderStatusPendingPayment,Currency:"CNY",TotalAmount:amount,OriginalAmount:amount,OnlinePaidAmount:amount}
            if err:=orders.Create(second,nil);err!=nil{t.Fatal(err)}
            attempts:=make([]models.Payment,n)
            for i:=range attempts{
                attempts[i]=models.Payment{OrderID:second.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:amount,Currency:"CNY",Status:constants.PaymentStatusPending,OrderNetAmount:amount,OrderNetCurrency:"CNY"}
                if err:=db.Create(&attempts[i]).Error;err!=nil{t.Fatal(err)}
            }
            if winners:=runCallbackRace(t,n,func(i int)callbackRaceResult{
                p,o:=attempts[i],*second
                input:=PaymentCallbackInput{PaymentID:p.ID,OrderNo:o.OrderNo,ChannelID:p.ChannelID,Status:constants.PaymentStatusSuccess,Amount:amount,Currency:"CNY",ProviderRef:fmt.Sprintf("ci-distinct-%d",i)}
                current,changed,err:=svc.applyPaymentUpdate(&p,&o,input.Status,input,time.Now())
                if err==nil&&(current==nil||current.ProviderRef!=input.ProviderRef||(changed&&current.Status!=constants.PaymentStatusSuccess)||(!changed&&(!current.ReconciliationRequired||current.ReconciliationReason!="order_already_funded"))){err=fmt.Errorf("distinct receipt not accounted or held")}
                return callbackRaceResult{changed,err}
            });winners!=1{t.Fatalf("distinct payment winners=%d",winners)}
            var accounted,held int64
            if err:=db.Model(&models.Payment{}).Where("order_id = ? AND status = ?",second.ID,constants.PaymentStatusSuccess).Count(&accounted).Error;err!=nil||accounted!=1{t.Fatalf("distinct accounted=%d err=%v",accounted,err)}
            if err:=db.Model(&models.Payment{}).Where("order_id = ? AND reconciliation_required = ? AND status = ? AND provider_ref <> ''",second.ID,true,constants.PaymentStatusPending).Count(&held).Error;err!=nil||held!=int64(n-1){t.Fatalf("distinct held=%d err=%v",held,err)}
            t.Logf("%d distinct verified receipts: exactly one accounted, %d durably held",n,n-1)
            t.Logf("%d concurrent success calls: one recharge credit and one paid transition; %d late/duplicate callbacks retained terminal states",n,n)
        })
    }
}
