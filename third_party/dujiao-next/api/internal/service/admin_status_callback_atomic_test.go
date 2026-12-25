package service

import (
    "fmt"
    "testing"
    "time"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAdminStatusCallbackAndParentStateCommitAtomically(t *testing.T){
    for _,scenario:=range []string{"single-paid","parent-paid","parent-complete","parent-refund-status","child-complete","child-outbox-failure","child-parent-write-failure","parent-paid-outbox-failure"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t);createTestUser(t,db,861)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            root:=createTestOrder(t,db,861,"admin-status-root-"+scenario,decimal.NewFromInt(100))
            isParent:=scenario!="single-paid"
            var child *models.Order
            if isParent{child=createTestOrder(t,db,861,"admin-status-child-"+scenario,decimal.NewFromInt(100));if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}}
            from,target:=constants.OrderStatusPendingPayment,constants.OrderStatusPaid
            if scenario=="parent-complete"||scenario=="child-complete"||scenario=="child-outbox-failure"||scenario=="child-parent-write-failure"{from,target=constants.OrderStatusDelivered,constants.OrderStatusCompleted}
            if scenario=="parent-refund-status"{from,target=constants.OrderStatusCompleted,constants.OrderStatusPartiallyRefunded}
            orders:=repository.NewOrderRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
            family:=[]*models.Order{root};if isParent{family=append(family,child)}
            for _,o:=range family{
                fields:=map[string]interface{}{"status":from}
                if from!=constants.OrderStatusPendingPayment{fields["paid_at"]=time.Now()}
                if err:=db.Model(o).Updates(fields).Error;err!=nil{t.Fatal(err)}
                ref:=models.DownstreamOrderRef{OrderID:o.ID,ApiCredentialID:1,DownstreamOrderNo:o.OrderNo,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
                if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            }
            if scenario=="child-outbox-failure"||scenario=="parent-paid-outbox-failure"{
                if err:=db.Exec(fmt.Sprintf("CREATE TRIGGER fail_admin_status_event BEFORE UPDATE OF callback_revision ON downstream_order_refs WHEN OLD.order_id=%d BEGIN SELECT RAISE(ABORT,'synthetic callback failure'); END",child.ID)).Error;err!=nil{t.Fatal(err)}
            }
            if scenario=="child-parent-write-failure"{
                if err:=db.Exec(fmt.Sprintf("CREATE TRIGGER fail_admin_parent_write BEFORE UPDATE OF status ON orders WHEN OLD.id=%d BEGIN SELECT RAISE(ABORT,'synthetic parent write failure'); END",root.ID)).Error;err!=nil{t.Fatal(err)}
            }
            svc:=&OrderService{orderRepo:orders,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db)}
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,orders,nil,nil))
            orderID:=root.ID
            if scenario=="child-complete"||scenario=="child-outbox-failure"||scenario=="child-parent-write-failure"{orderID=child.ID}
            _,err:=svc.UpdateOrderStatus(orderID,target)
            failed:=scenario=="child-outbox-failure"||scenario=="child-parent-write-failure"||scenario=="parent-paid-outbox-failure"
            if failed&&err==nil{t.Fatal("failed outbox/parent write accepted")}
            if !failed&&err!=nil{t.Fatal(err)}
            status:=target;revision:=uint64(1);if failed{status=from;revision=0}
            for _,o:=range family{
                var saved models.Order;if e:=db.First(&saved,o.ID).Error;e!=nil{t.Fatal(e)}
                ref,e:=refs.GetByOrderID(o.ID);if e!=nil||ref==nil{t.Fatal(e)}
                if saved.Status!=status||ref.CallbackRevision!=revision{t.Fatalf("order %d status=%s revision=%d want %s/%d",o.ID,saved.Status,ref.CallbackRevision,status,revision)}
                if !failed&&ref.CallbackNextAt==nil{t.Fatal("callback not due")}
            }
        })
    }
}
