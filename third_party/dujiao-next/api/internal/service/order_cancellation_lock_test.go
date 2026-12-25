package service

import (
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

func TestCancellationRechecksLockedOrderAndChildrenBeforeRelease(t *testing.T){
    for _,scenario:=range []string{"paid-after-read","child-paid-after-read","admin-single-paid-after-read","pending-success"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t)
            createTestUser(t,db,861)
            repo:=repository.NewOrderRepository(db)
            svc:=&OrderService{orderRepo:repo,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db)}
            root:=createTestOrder(t,db,861,"cancel-"+scenario,decimal.NewFromInt(50))
            var child *models.Order
            if scenario=="child-paid-after-read"{
                child=createTestOrder(t,db,861,"child-"+scenario,decimal.NewFromInt(50))
                if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}
            }
            before,err:=repo.GetByID(root.ID)
            if err!=nil||before==nil{t.Fatal(err)}
            target:=root
            if child!=nil{target=child}
            if scenario!="pending-success"{
                if err:=db.Model(target).Update("status",constants.OrderStatusPaid).Error;err!=nil{t.Fatal(err)}
            }
            if scenario=="admin-single-paid-after-read"{
                err=repo.Transaction(func(tx *gorm.DB)error{return svc.cancelSingleOrderInTx(tx,before,constants.OrderStatusCanceled,map[string]interface{}{"canceled_at":time.Now()})})
            }else{err=svc.cancelOrderWithChildren(before,false)}
            var savedRoot,savedTarget models.Order
            if e:=db.First(&savedRoot,root.ID).Error;e!=nil{t.Fatal(e)}
            if e:=db.First(&savedTarget,target.ID).Error;e!=nil{t.Fatal(e)}
            if scenario=="pending-success"{
                if err!=nil||savedRoot.Status!=constants.OrderStatusCanceled{t.Fatalf("fresh cancellation failed: %v",err)}
                return
            }
            if !errors.Is(err,ErrOrderCancelNotAllowed)||savedTarget.Status!=constants.OrderStatusPaid||savedTarget.CanceledAt!=nil{
                t.Fatalf("stale cancellation mutated paid order: %s %v",savedTarget.Status,err)
            }
            if child!=nil&&savedRoot.Status!=constants.OrderStatusPendingPayment{t.Fatal("parent changed despite paid child")}
        })
    }
}
