package service

import (
    "testing"

    "github.com/dujiao-next/internal/config"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "gorm.io/gorm"
)

type fulfillmentEventObserveRepo struct{
    repository.OrderRepository
    refID uint
    revision uint64
}
func(r *fulfillmentEventObserveRepo)Transaction(fn func(*gorm.DB)error)error{
    return r.OrderRepository.Transaction(func(tx *gorm.DB)error{
        if err:=fn(tx);err!=nil{return err}
        var ref models.DownstreamOrderRef
        if err:=tx.First(&ref,r.refID).Error;err!=nil{return err}
        r.revision=ref.CallbackRevision
        return nil
    })
}

func TestFulfillmentCallbackEventStagedWithContentAndInventory(t *testing.T){
    for _,scenario:=range []string{"manual-root","manual-child","auto-root","auto-child","manual-stage-fails","auto-stage-fails"}{
        t.Run(scenario,func(t *testing.T){
            db:=setupFulfillmentServiceTestDB(t)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            orders:=repository.NewOrderRepository(db)
            order:=&models.Order{OrderNo:"fixture-"+scenario,UserID:1,Status:constants.OrderStatusPaid,Currency:"CNY"}
            var parent *models.Order
            child:=scenario=="manual-child"||scenario=="auto-child"||scenario=="auto-stage-fails"
            if child{
                parent=&models.Order{OrderNo:"root-"+scenario,UserID:1,Status:constants.OrderStatusPaid,Currency:"CNY"}
                if err:=orders.Create(parent,nil);err!=nil{t.Fatal(err)}
                order.ParentID=&parent.ID
            }
            manual:=scenario=="manual-root"||scenario=="manual-child"||scenario=="manual-stage-fails"
            item:=models.OrderItem{ProductID:10,SKUID:11,Quantity:1,TitleJSON:models.JSON{"en-US":"fixture"},FulfillmentType:constants.FulfillmentTypeAuto}
            if manual{item.FulfillmentType=constants.FulfillmentTypeManual}
            if err:=orders.Create(order,[]models.OrderItem{item});err!=nil{t.Fatal(err)}
            secret:=&models.CardSecret{ProductID:10,SKUID:11,Secret:"synthetic-fixture",Status:models.CardSecretStatusAvailable}
            if err:=db.Create(secret).Error;err!=nil{t.Fatal(err)}
            refID:=order.ID;if parent!=nil{refID=parent.ID}
            refs:=repository.NewDownstreamOrderRefRepository(db)
            ref:=&models.DownstreamOrderRef{OrderID:refID,ApiCredentialID:1,DownstreamOrderNo:"fixture-"+scenario,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
            if err:=refs.Create(ref);err!=nil{t.Fatal(err)}
            wrapped:=&fulfillmentEventObserveRepo{OrderRepository:orders,refID:ref.ID}
            svc:=NewFulfillmentService(wrapped,repository.NewFulfillmentRepository(db),repository.NewCardSecretRepository(db),nil,nil,config.EmailConfig{},nil)
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,orders,nil,nil))
            failing:=scenario=="manual-stage-fails"||scenario=="auto-stage-fails"
            if failing{
                if err:=db.Exec("CREATE TRIGGER fail_fulfillment_event BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'fixture failure'); END").Error;err!=nil{t.Fatal(err)}
            }
            var result *models.Fulfillment;var err error
            if manual{result,err=svc.CreateManual(CreateManualInput{OrderID:order.ID,AdminID:1,Payload:"synthetic fixture"})}else{result,err=svc.CreateAuto(order.ID)}
            var current models.Order;var root models.Order;var card models.CardSecret;var count int64
            if err:=db.First(&current,order.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.First(&root,refID).Error;err!=nil{t.Fatal(err)}
            if err:=db.First(&card,secret.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.Model(&models.Fulfillment{}).Where("order_id=?",order.ID).Count(&count).Error;err!=nil{t.Fatal(err)}
            saved,lookupErr:=refs.GetByID(ref.ID);if lookupErr!=nil||saved==nil{t.Fatal(lookupErr)}
            if failing{
                if err==nil||result!=nil||count!=0||current.Status!=constants.OrderStatusPaid||root.Status!=constants.OrderStatusPaid||card.Status!=models.CardSecretStatusAvailable||saved.CallbackRevision!=0{t.Fatal("outbox failure did not roll back fulfillment and stock")}
                return
            }
            if err!=nil||result==nil||count!=1||saved.CallbackRevision!=1||saved.CallbackEventKey==""||saved.CallbackNextAt==nil||wrapped.revision!=1{t.Fatalf("event absent before commit: revision=%d final=%d err=%v",wrapped.revision,saved.CallbackRevision,err)}
            if !manual&&card.Status!=models.CardSecretStatusUsed{t.Fatal("auto fulfillment unavailable")}
        })
    }
}
