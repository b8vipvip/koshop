package service

import (
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/upstream"
    "gorm.io/gorm"
)

type procurementCallbackObserveRepo struct{
    repository.ProcurementOrderRepository
    refID uint
    revision uint64
}
func(r *procurementCallbackObserveRepo)Transaction(fn func(*gorm.DB)error)error{
    return r.ProcurementOrderRepository.Transaction(func(tx *gorm.DB)error{
        if err:=fn(tx);err!=nil{return err}
        var ref models.DownstreamOrderRef
        if err:=tx.First(&ref,r.refID).Error;err!=nil{return err}
        r.revision=ref.CallbackRevision
        return nil
    })
}

func TestProcurementLocalCallbackEventCommitsWithBusinessState(t *testing.T){
    for _,scenario:=range []string{"delivery","child-delivery","cancel","delivery-failure","child-delivery-failure","cancel-failure"}{
        t.Run(scenario,func(t *testing.T){
            db:=setupProcurementTestDB(t)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            order:=createProcTestOrder(t,db,"fixture-"+scenario,constants.OrderStatusFulfilling,constants.FulfillmentTypeUpstream)
            rootID:=order.ID
            if scenario=="child-delivery"||scenario=="child-delivery-failure"{
                parent:=&models.Order{OrderNo:"parent-"+scenario,UserID:order.UserID,Status:constants.OrderStatusFulfilling,Currency:"CNY"}
                if err:=db.Create(parent).Error;err!=nil{t.Fatal(err)}
                if err:=db.Model(order).Update("parent_id",parent.ID).Error;err!=nil{t.Fatal(err)}
                rootID=parent.ID
            }
            proc:=createTestProcurementOrder(t,db,1,order.ID,order.OrderNo,constants.ProcurementStatusAccepted)
            refs:=repository.NewDownstreamOrderRefRepository(db)
            ref:=&models.DownstreamOrderRef{OrderID:rootID,ApiCredentialID:1,DownstreamOrderNo:"ref-"+scenario,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
            if err:=refs.Create(ref);err!=nil{t.Fatal(err)}
            svc:=newTestProcurementService(db,NewSiteConnectionService(repository.NewSiteConnectionRepository(db),"fixture",t.TempDir()))
            wrapped:=&procurementCallbackObserveRepo{ProcurementOrderRepository:repository.NewProcurementOrderRepository(db),refID:ref.ID}
            svc.procRepo=wrapped
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,repository.NewOrderRepository(db),nil,nil))
            fail:=scenario=="delivery-failure"||scenario=="child-delivery-failure"||scenario=="cancel-failure"
            if fail{if err:=db.Exec("CREATE TRIGGER fail_proc_event BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'fixture outbox failure'); END").Error;err!=nil{t.Fatal(err)}}
            canceled:=scenario=="cancel"||scenario=="cancel-failure"
            var err error
            if canceled{err=svc.HandleUpstreamCallback(proc.ID,"canceled",nil)}else{err=svc.HandleUpstreamCallback(proc.ID,"delivered",&upstream.UpstreamFulfillment{Status:constants.FulfillmentStatusDelivered,Payload:"synthetic"})}
            var current models.Order;var currentProc models.ProcurementOrder;var count int64
            if err:=db.First(&current,order.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.First(&currentProc,proc.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.Model(&models.Fulfillment{}).Where("order_id=?",order.ID).Count(&count).Error;err!=nil{t.Fatal(err)}
            saved,e:=refs.GetByID(ref.ID);if e!=nil||saved==nil{t.Fatal(e)}
            if fail{
                if err==nil||current.Status!=constants.OrderStatusFulfilling||currentProc.Status!=constants.ProcurementStatusAccepted||count!=0||saved.CallbackRevision!=0{t.Fatal("outbox failure did not roll back procurement and local fulfillment")}
                return
            }
            if err!=nil||wrapped.revision!=1||saved.CallbackRevision!=1||saved.CallbackNextAt==nil{t.Fatalf("event missing from transaction: before=%d after=%d err=%v",wrapped.revision,saved.CallbackRevision,err)}
            if canceled{
                if current.Status!=constants.OrderStatusPaid||currentProc.Status!=constants.ProcurementStatusCanceled||count!=0{t.Fatal("cancellation status mismatch")}
            }else if current.Status!=constants.OrderStatusDelivered||currentProc.Status!=constants.ProcurementStatusFulfilled||count!=1{t.Fatal("delivery state mismatch")}
        })
    }
}
