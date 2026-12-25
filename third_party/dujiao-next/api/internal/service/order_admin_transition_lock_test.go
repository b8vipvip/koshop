package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

type staleAdminOrderRepo struct{
    repository.OrderRepository
    change func()error
}
func (r *staleAdminOrderRepo)GetByID(id uint)(*models.Order,error){
    old,err:=r.OrderRepository.GetByID(id)
    if err!=nil{return nil,err}
    if r.change!=nil{fn:=r.change;r.change=nil;if err:=fn();err!=nil{return nil,err}}
    return old,nil
}
func TestAdminOrderTransitionsRejectStalePaidCompletedAndRefundedStates(t *testing.T){
    for _,scenario:=range []string{"pay-canceled","deliver-refunded","parent-complete-refunded-child","partial-after-full-refund","child-deliver-refunded-parent"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t)
            createTestUser(t,db,801)
            repo:=repository.NewOrderRepository(db)
            root:=createTestOrder(t,db,801,"admin-"+scenario,decimal.NewFromInt(50))
            rootStatus:=constants.OrderStatusPendingPayment
            target:=constants.OrderStatusPaid
            next:=constants.OrderStatusCanceled
            var child *models.Order
            switch scenario{
            case "deliver-refunded":
                rootStatus=constants.OrderStatusPaid;target=constants.OrderStatusDelivered;next=constants.OrderStatusRefunded
            case "parent-complete-refunded-child","partial-after-full-refund":
                child=createTestOrder(t,db,801,"child-"+scenario,decimal.NewFromInt(50))
                if err:=db.Model(child).Updates(map[string]interface{}{"parent_id":root.ID,"status":constants.OrderStatusDelivered}).Error;err!=nil{t.Fatal(err)}
                rootStatus=constants.OrderStatusDelivered;target=constants.OrderStatusCompleted;next=constants.OrderStatusRefunded
                if scenario=="partial-after-full-refund"{target=constants.OrderStatusPartiallyRefunded}
            }
            request:=root
            if scenario=="child-deliver-refunded-parent"{
                rootStatus=constants.OrderStatusRefunded
                child=createTestOrder(t,db,801,"child-"+scenario,decimal.NewFromInt(50))
                if err:=db.Model(child).Updates(map[string]interface{}{"parent_id":root.ID,"status":constants.OrderStatusPaid}).Error;err!=nil{t.Fatal(err)}
                request=child;target=constants.OrderStatusDelivered;next=constants.OrderStatusPaid
            }
            if err:=db.Model(root).Update("status",rootStatus).Error;err!=nil{t.Fatal(err)}
            changed:=root;if scenario=="parent-complete-refunded-child"||scenario=="child-deliver-refunded-parent"{changed=child}
            wrapped:=&staleAdminOrderRepo{OrderRepository:repo,change:func()error{return db.Model(changed).Update("status",next).Error}}
            svc:=&OrderService{orderRepo:wrapped,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db)}
            result,err:=svc.UpdateOrderStatus(request.ID,target)
            if result!=nil||!errors.Is(err,ErrOrderStatusInvalid){t.Fatalf("stale admin transition accepted: %v",err)}
            var current models.Order
            if err:=db.First(&current,changed.ID).Error;err!=nil||current.Status!=next{t.Fatal("current terminal state regressed")}
        })
    }
}
