package service

import(
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/shopspring/decimal"
)

func TestStaleRechargeCallbackCannotRegressSuccessfulCredit(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    payment,recharge:=createWalletRechargeFixture(t,db,constants.PaymentStatusPending,constants.WalletRechargeStatusPending)
    stale:=*payment
    if _,err:=svc.HandleCallback(buildWalletRechargeCallbackInput(payment,recharge,constants.PaymentStatusSuccess,"fixture-success"));err!=nil{t.Fatal(err)}
    updated,newSuccess,err:=svc.applyWalletRechargePaymentUpdate(&stale,constants.PaymentStatusFailed,buildWalletRechargeCallbackInput(&stale,recharge,constants.PaymentStatusFailed,"fixture-late-failed"),time.Now())
    if err!=nil||updated==nil||updated.Status!=constants.PaymentStatusSuccess||newSuccess{t.Fatalf("late callback regressed payment: %v",err)}
    assertWalletRechargeSuccessState(t,db,payment.ID,recharge.ID,recharge.UserID,recharge.Amount.Decimal)
}

func TestStaleOrderCallbackCannotRegressPaymentOrRepeatPaidTransition(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    now:=time.Now()
    user:=&models.User{Email:"callback-stale@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(10))
    order:=&models.Order{OrderNo:"callback-stale-fixture",UserID:user.ID,Status:constants.OrderStatusPendingPayment,Currency:"CNY",OriginalAmount:amount,TotalAmount:amount,OnlinePaidAmount:amount}
    if err:=db.Create(order).Error;err!=nil{t.Fatal(err)}
    payment:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:amount,Currency:"CNY",Status:constants.PaymentStatusPending}
    if err:=db.Create(payment).Error;err!=nil{t.Fatal(err)}
    oldPayment,oldOrder:=*payment,*order
    receipt:=PaymentCallbackInput{PaymentID:payment.ID,OrderNo:order.OrderNo,ChannelID:payment.ChannelID,Status:constants.PaymentStatusSuccess,Amount:amount,Currency:"CNY"}
    if _,err:=svc.HandleCallback(receipt);err!=nil{t.Fatal(err)}
    late:=receipt;late.Status=constants.PaymentStatusFailed
    output,paid,err:=svc.applyPaymentUpdate(&oldPayment,&oldOrder,late.Status,late,now)
    if err!=nil||output==nil||output.Status!=constants.PaymentStatusSuccess||paid{t.Fatal("late failure regressed terminal receipt")}
    duplicate,paid,err:=svc.applyPaymentUpdate(&oldPayment,&oldOrder,receipt.Status,receipt,now)
    if err!=nil||duplicate==nil||duplicate.Status!=constants.PaymentStatusSuccess||paid{t.Fatal("stale duplicate repeated paid transition")}
    var saved models.Order
    if err:=db.First(&saved,order.ID).Error;err!=nil||saved.Status!=constants.OrderStatusPaid{t.Fatal("order state regressed")}
}
