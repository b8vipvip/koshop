package service

import (
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)
func TestOrderCancellationCallbackCommitAndReservationRollback(t *testing.T){
    for _,scenario:=range []string{"root","root-children","admin-child","root-failure","admin-child-failure"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            createTestUser(t,db,861)
            orders:=repository.NewOrderRepository(db)
            root:=createTestOrder(t,db,861,"cancel-event-"+scenario,decimal.NewFromInt(50))
            target:=root
            admin:=scenario=="admin-child"||scenario=="admin-child-failure"
            if scenario=="root-children"||admin{
                child:=createTestOrder(t,db,861,"cancel-child-"+scenario,decimal.NewFromInt(50))
                if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}
                if admin{target=child}
            }
            refs:=repository.NewDownstreamOrderRefRepository(db)
            ref:=&models.DownstreamOrderRef{OrderID:root.ID,ApiCredentialID:1,DownstreamOrderNo:"ref-"+scenario,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
            if err:=refs.Create(ref);err!=nil{t.Fatal(err)}
            svc:=&OrderService{orderRepo:orders,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db),paymentRepo:repository.NewPaymentRepository(db)}
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,orders,nil,nil))
            fail:=scenario=="root-failure"||scenario=="admin-child-failure"
            if fail{if err:=db.Exec("CREATE TRIGGER fail_cancel_event BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'fixture outbox failure'); END").Error;err!=nil{t.Fatal(err)}}
            snapshot,err:=orders.GetByID(target.ID);if err!=nil||snapshot==nil{t.Fatal(err)}
            if admin{err=orders.Transaction(func(tx *gorm.DB)error{return svc.cancelSingleOrderInTx(tx,snapshot,constants.OrderStatusCanceled,map[string]interface{}{"canceled_at":time.Now()})})}else{err=svc.cancelOrderWithChildren(snapshot,false)}
            var current,rootState models.Order
            if e:=db.First(&current,target.ID).Error;e!=nil{t.Fatal(e)}
            if e:=db.First(&rootState,root.ID).Error;e!=nil{t.Fatal(e)}
            saved,e:=refs.GetByID(ref.ID);if e!=nil||saved==nil{t.Fatal(e)}
            if fail{
                if err==nil||current.Status!=constants.OrderStatusPendingPayment||rootState.Status!=constants.OrderStatusPendingPayment||saved.CallbackRevision!=0{t.Fatal("failed callback storage failed to roll back cancellation")}
                return
            }
            if err!=nil||current.Status!=constants.OrderStatusCanceled||rootState.Status!=constants.OrderStatusCanceled||saved.CallbackRevision!=1||saved.CallbackNextAt==nil{t.Fatalf("cancellation event/state not committed: err=%v status=%s root=%s revision=%d",err,current.Status,rootState.Status,saved.CallbackRevision)}
        })
    }
}
