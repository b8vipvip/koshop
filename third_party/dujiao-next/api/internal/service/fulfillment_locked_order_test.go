package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/config"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "gorm.io/gorm"
)

// Mutate the real fixture after the initial GetByID and before the actual
// business transaction begins. No runtime database or remote calls are used.
type fulfillmentBeforeTxRepo struct{
    repository.OrderRepository
    before func()error
}
func(r *fulfillmentBeforeTxRepo)Transaction(fn func(*gorm.DB)error)error{
    if r.before!=nil{if err:=r.before();err!=nil{return err}}
    return r.OrderRepository.Transaction(fn)
}

func TestFulfillmentRechecksCurrentOrderAndRootBeforeInventoryUse(t *testing.T){
    for _,scenario:=range []string{"manual-canceled","auto-refunded","auto-root-canceled","auto-item-changed","auto-parent-sync"}{
        t.Run(scenario,func(t *testing.T){
            db:=setupFulfillmentServiceTestDB(t)
            orders:=repository.NewOrderRepository(db)
            order:=&models.Order{OrderNo:"fixture-"+scenario,UserID:1,Status:constants.OrderStatusPaid,Currency:"CNY"}
            var parent *models.Order
            if scenario=="auto-root-canceled"||scenario=="auto-parent-sync"{
                parent=&models.Order{OrderNo:"root-"+scenario,UserID:1,Status:constants.OrderStatusPaid,Currency:"CNY"}
                if err:=orders.Create(parent,nil);err!=nil{t.Fatal(err)}
                order.ParentID=&parent.ID
            }
            item:=models.OrderItem{ProductID:10,SKUID:11,Quantity:1,TitleJSON:models.JSON{"zh-CN":"synthetic fixture"},FulfillmentType:constants.FulfillmentTypeAuto}
            if scenario=="manual-canceled"{item.FulfillmentType=constants.FulfillmentTypeManual}
            if err:=orders.Create(order,[]models.OrderItem{item});err!=nil{t.Fatal(err)}
            secret:=&models.CardSecret{ProductID:10,SKUID:11,Secret:"synthetic-fixture",Status:models.CardSecretStatusAvailable}
            if err:=db.Create(secret).Error;err!=nil{t.Fatal(err)}
            wrapped:=&fulfillmentBeforeTxRepo{OrderRepository:orders,before:func()error{
                switch scenario{
                case "manual-canceled":return db.Model(order).Update("status",constants.OrderStatusCanceled).Error
                case "auto-refunded":return db.Model(order).Update("status",constants.OrderStatusRefunded).Error
                case "auto-root-canceled":return db.Model(parent).Update("status",constants.OrderStatusCanceled).Error
                case "auto-item-changed":return db.Model(&models.OrderItem{}).Where("order_id = ?",order.ID).Update("fulfillment_type",constants.FulfillmentTypeManual).Error
                default:return nil
                }
            }}
            svc:=NewFulfillmentService(wrapped,repository.NewFulfillmentRepository(db),repository.NewCardSecretRepository(db),nil,nil,config.EmailConfig{},nil)
            var result *models.Fulfillment
            var err error
            if scenario=="manual-canceled"{result,err=svc.CreateManual(CreateManualInput{OrderID:order.ID,AdminID:1,Payload:"fixture"})}else{result,err=svc.CreateAuto(order.ID)}
            var stored models.CardSecret
            if lookupErr:=db.First(&stored,secret.ID).Error;lookupErr!=nil{t.Fatal(lookupErr)}
            var count int64
            if lookupErr:=db.Model(&models.Fulfillment{}).Count(&count).Error;lookupErr!=nil{t.Fatal(lookupErr)}
            if scenario=="auto-parent-sync"{
                if err!=nil||result==nil||count!=1||stored.Status!=models.CardSecretStatusUsed{t.Fatalf("valid child failed: %v",err)}
                var root models.Order
                if err:=db.First(&root,parent.ID).Error;err!=nil{t.Fatal(err)}
                if root.Status!=constants.OrderStatusCompleted{t.Fatalf("parent not synchronized without queue: %s",root.Status)}
                return
            }
            want:=ErrOrderStatusInvalid
            if scenario=="auto-item-changed"{want=ErrFulfillmentNotAuto}
            if !errors.Is(err,want)||result!=nil||count!=0||stored.Status!=models.CardSecretStatusAvailable{t.Fatalf("stale fulfillment escaped: count=%d err=%v",count,err)}
        })
    }
}
