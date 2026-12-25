package service

import(
    "fmt"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestCanceledFamilyAffiliateAuthorityAndCallbackAtomic(t *testing.T){
    for _,scenario:=range []string{"root-user","last-child-admin","one-child-admin","commission-failure","outbox-failure"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t);createTestUser(t,db,861)
            if err:=db.AutoMigrate(&models.AffiliateProfile{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            promoter:=createAffiliateTestUser(t,db,"cancel-promoter@example.invalid")
            profile:=createAffiliateTestProfile(t,db,promoter.ID,"cancel-promoter",constants.AffiliateProfileStatusActive)
            promoter2:=createAffiliateTestUser(t,db,"cancel-bound-promoter@example.invalid")
            profile2:=createAffiliateTestProfile(t,db,promoter2.ID,"cancel-bound",constants.AffiliateProfileStatusActive)
            root:=createTestOrder(t,db,861,"cancel-commission-root",decimal.NewFromInt(100))
            family:=[]*models.Order{root}
            children:=2;if scenario=="last-child-admin"{children=1}
            for i:=0;i<children;i++{
                child:=createTestOrder(t,db,861,fmt.Sprintf("cancel-commission-child-%d",i),decimal.NewFromInt(50))
                if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}
                family=append(family,child)
            }
            orders:=repository.NewOrderRepository(db);repo:=repository.NewAffiliateRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
            affiliate:=NewAffiliateService(repo,repository.NewUserRepository(db),orders,repository.NewProductRepository(db),nil)
            for _,order:=range family{
                row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:order.TotalAmount,CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(10)),Status:constants.AffiliateCommissionStatusAvailable}
                if err:=repo.CreateCommission(&row);err!=nil{t.Fatal(err)}
                ref:=models.DownstreamOrderRef{OrderID:order.ID,ApiCredentialID:1,DownstreamOrderNo:order.OrderNo,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
                if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            }
            // Preserve an already-withdrawing historical row: we do not rewrite payouts.
            withdraw:=models.AffiliateWithdrawRequest{AffiliateProfileID:profile2.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(5)),Channel:"synthetic",Account:"fixture",Status:constants.AffiliateWithdrawStatusPendingReview}
            if err:=db.Create(&withdraw).Error;err!=nil{t.Fatal(err)}
            boundID:=withdraw.ID
            bound:=models.AffiliateCommission{AffiliateProfileID:profile2.ID,OrderID:root.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:root.TotalAmount,CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(5)),Status:constants.AffiliateCommissionStatusAvailable,WithdrawRequestID:&boundID}
            if err:=repo.CreateCommission(&bound);err!=nil{t.Fatal(err)}
            svc:=&OrderService{orderRepo:orders,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db),affiliateSvc:affiliate,paymentRepo:repository.NewPaymentRepository(db)}
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,orders,nil,nil))
            failure:=scenario=="commission-failure"||scenario=="outbox-failure"
            if scenario=="commission-failure"{if err:=db.Exec("CREATE TRIGGER fail_cancel_commission BEFORE UPDATE OF status ON affiliate_commissions BEGIN SELECT RAISE(ABORT,'synthetic commission failure'); END").Error;err!=nil{t.Fatal(err)}}
            if scenario=="outbox-failure"{if err:=db.Exec("CREATE TRIGGER fail_cancel_commission BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'synthetic outbox failure'); END").Error;err!=nil{t.Fatal(err)}}
            call:=func()error{
                if scenario=="last-child-admin"||scenario=="one-child-admin"{_,err:=svc.UpdateOrderStatus(family[1].ID,constants.OrderStatusCanceled);return err}
                _,err:=svc.CancelOrder(root.ID,861);return err
            }
            err:=call()
            if failure{
                if err==nil{t.Fatal("commission/outbox failure returned cancellation success")}
                for _,order:=range family{
                    var current models.Order
                    if err:=db.First(&current,order.ID).Error;err!=nil||current.Status!=constants.OrderStatusPendingPayment{t.Fatal("order not rolled back")}
                    commission,e:=repo.GetCommissionByOrderAndProfile(order.ID,profile.ID,constants.AffiliateCommissionTypeOrder)
                    if e!=nil||commission==nil||commission.Status!=constants.AffiliateCommissionStatusAvailable{t.Fatal("commission not rolled back")}
                    ref,e:=refs.GetByOrderID(order.ID);if e!=nil||ref==nil||ref.CallbackRevision!=0{t.Fatal("callback not rolled back")}
                }
                if err:=db.Exec("DROP TRIGGER fail_cancel_commission").Error;err!=nil{t.Fatal(err)}
                err=call()
            }
            if err!=nil{t.Fatal(err)}
            for i,order:=range family{
                commission,e:=repo.GetCommissionByOrderAndProfile(order.ID,profile.ID,constants.AffiliateCommissionTypeOrder)
                if e!=nil||commission==nil{t.Fatal(e)}
                want:=constants.AffiliateCommissionStatusRejected
                if scenario=="one-child-admin"&&i==2{want=constants.AffiliateCommissionStatusAvailable}
                if commission.Status!=want{t.Fatalf("order %d commission status=%s want=%s",order.ID,commission.Status,want)}
            }
            var currentBound models.AffiliateCommission
            if err:=db.First(&currentBound,bound.ID).Error;err!=nil||currentBound.Status!=constants.AffiliateCommissionStatusAvailable||currentBound.WithdrawRequestID==nil{t.Fatal("historical withdrawing commission changed")}
        })
    }
}
