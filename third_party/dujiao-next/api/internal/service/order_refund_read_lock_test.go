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

type refundReadRepairRepo struct{
    repository.OrderRepository
    calls int
}
func(r *refundReadRepairRepo)Transaction(fn func(*gorm.DB)error)error{r.calls++;return r.OrderRepository.Transaction(fn)}

func TestOrderReadRefundRepairUsesCurrentLockedFamily(t *testing.T){
    for _,scenario:=range []string{"stale-partial","stale-cancelled-parent","foreign-current-owner","rollback-children","fresh-repair","coherent-no-write"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t)
            createTestUser(t,db,861);createTestUser(t,db,862)
            repo:=repository.NewOrderRepository(db)
            wrapped:=&refundReadRepairRepo{OrderRepository:repo}
            svc:=&OrderService{orderRepo:wrapped}
            now:=time.Now()
            root:=createTestOrder(t,db,861,"root-"+scenario,decimal.NewFromInt(50))
            partial:=models.NewMoneyFromDecimal(decimal.NewFromInt(10))
            full:=models.NewMoneyFromDecimal(decimal.NewFromInt(50))
            if err:=db.Model(root).Updates(map[string]any{"status":constants.OrderStatusDelivered,"paid_at":now,"refunded_amount":partial}).Error;err!=nil{t.Fatal(err)}
            var childA,childB *models.Order
            if scenario=="stale-cancelled-parent"||scenario=="rollback-children"{
                if err:=db.Model(root).Updates(map[string]any{"status":constants.OrderStatusPaid,"refunded_amount":models.NewMoneyFromDecimal(decimal.Zero)}).Error;err!=nil{t.Fatal(err)}
                for i:=0;i<2;i++{
                    child:=createTestOrder(t,db,861,[]string{"child-a-","child-b-"}[i]+scenario,decimal.NewFromInt(50))
                    updates:=map[string]any{"parent_id":root.ID,"paid_at":now,"status":constants.OrderStatusDelivered}
                    if scenario=="rollback-children"{updates["refunded_amount"]=partial}
                    if err:=db.Model(child).Updates(updates).Error;err!=nil{t.Fatal(err)}
                    if i==0{childA=child}else{childB=child}
                }
            }
            if scenario=="coherent-no-write"{if err:=db.Model(root).Update("status",constants.OrderStatusPartiallyRefunded).Error;err!=nil{t.Fatal(err)}}
            before,err:=repo.GetByID(root.ID);if err!=nil||before==nil{t.Fatal(err)}
            switch scenario{
            case "stale-partial":
                err=db.Model(root).Updates(map[string]any{"status":constants.OrderStatusRefunded,"refunded_amount":full}).Error
            case "stale-cancelled-parent":
                err=db.Model(root).Update("status",constants.OrderStatusCanceled).Error
                if err==nil{err=db.Model(&models.Order{}).Where("parent_id=?",root.ID).Update("status",constants.OrderStatusCanceled).Error}
            case "foreign-current-owner":
                err=db.Model(root).Update("user_id",862).Error
            case "rollback-children":
                err=db.Exec("CREATE TRIGGER fail_read_repair BEFORE UPDATE OF status ON orders WHEN NEW.order_no = 'child-b-rollback-children' BEGIN SELECT RAISE(ABORT,'fixture failure'); END").Error
            }
            if err!=nil{t.Fatal(err)}
            err=svc.ensureOrderRefundStatusSynced(before)
            var saved models.Order;if e:=db.First(&saved,root.ID).Error;e!=nil{t.Fatal(e)}
            switch scenario{
            case "stale-partial":
                if err!=nil||saved.Status!=constants.OrderStatusRefunded||before.Status!=saved.Status||before.RefundedAmount.StringFixed(2)!="50.00"{t.Fatalf("full refund regressed: %s/%s %v",saved.Status,before.Status,err)}
            case "stale-cancelled-parent":
                if err!=nil||saved.Status!=constants.OrderStatusCanceled||before.Status!=saved.Status{t.Fatalf("canceled parent regressed: %s/%s %v",saved.Status,before.Status,err)}
            case "foreign-current-owner":
                if err==nil||saved.Status!=constants.OrderStatusDelivered{t.Fatal("changed ownership allowed read repair")}
            case "rollback-children":
                var a,b models.Order
                if e:=db.First(&a,childA.ID).Error;e!=nil{t.Fatal(e)}
                if e:=db.First(&b,childB.ID).Error;e!=nil{t.Fatal(e)}
                if err==nil||saved.Status!=constants.OrderStatusPaid||a.Status!=constants.OrderStatusDelivered||b.Status!=constants.OrderStatusDelivered{t.Fatalf("partial repair escaped transaction: %v %s/%s/%s",err,saved.Status,a.Status,b.Status)}
            case "fresh-repair","coherent-no-write":
                if err!=nil||saved.Status!=constants.OrderStatusPartiallyRefunded||before.Status!=saved.Status{t.Fatal("valid repair failed")}
                if scenario=="coherent-no-write"&&wrapped.calls!=0{t.Fatal("coherent read opened write transaction")}
            }
        })
    }
}
