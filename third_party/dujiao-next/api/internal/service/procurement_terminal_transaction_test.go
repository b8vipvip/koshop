package service

import (
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/upstream"
)

func TestProcurementDeliveryRollsBackAndDoesNotRegressTerminalReceipt(t *testing.T){
    db:=setupProcurementTestDB(t)
    order:=createProcTestOrder(t,db,"terminal-proof",constants.OrderStatusFulfilling,constants.FulfillmentTypeUpstream)
    proc:=createTestProcurementOrder(t,db,1,order.ID,order.OrderNo,constants.ProcurementStatusAccepted)
    svc:=newTestProcurementService(db,NewSiteConnectionService(repository.NewSiteConnectionRepository(db),"fixture",t.TempDir()))
    uf:=&upstream.UpstreamFulfillment{Status:constants.FulfillmentStatusDelivered,Payload:"synthetic"}
    verify:=func(procStatus,orderStatus string,count int64){
        t.Helper()
        var p models.ProcurementOrder;var o models.Order;var n int64
        if err:=db.First(&p,proc.ID).Error;err!=nil{t.Fatal(err)}
        if err:=db.First(&o,order.ID).Error;err!=nil{t.Fatal(err)}
        if err:=db.Model(&models.Fulfillment{}).Where("order_id = ?",order.ID).Count(&n).Error;err!=nil{t.Fatal(err)}
        if p.Status!=procStatus||o.Status!=orderStatus||n!=count{t.Fatalf("want %s/%s/%d got %s/%s/%d",procStatus,orderStatus,count,p.Status,o.Status,n)}
    }
    if err:=svc.HandleUpstreamCallback(proc.ID,"delivered",nil);err==nil{t.Fatal("missing delivery evidence accepted")}
    verify(constants.ProcurementStatusAccepted,constants.OrderStatusFulfilling,0)
    if err:=db.Exec("CREATE TRIGGER fail_proc_local_delivery BEFORE UPDATE OF status ON orders WHEN NEW.status = 'delivered' BEGIN SELECT RAISE(ABORT,'fixture failure'); END").Error;err!=nil{t.Fatal(err)}
    if err:=svc.HandleUpstreamCallback(proc.ID,"delivered",uf);err==nil{t.Fatal("failed transaction reported success")}
    verify(constants.ProcurementStatusAccepted,constants.OrderStatusFulfilling,0)
    if err:=db.Exec("DROP TRIGGER fail_proc_local_delivery").Error;err!=nil{t.Fatal(err)}
    if err:=svc.HandleUpstreamCallback(proc.ID,"delivered",uf);err!=nil{t.Fatal(err)}
    verify(constants.ProcurementStatusFulfilled,constants.OrderStatusDelivered,1)
    if err:=svc.HandleUpstreamCallback(proc.ID,"delivered",uf);err!=nil{t.Fatal(err)}
    if err:=svc.HandleUpstreamCallback(proc.ID,"canceled",nil);err!=nil{t.Fatal(err)}
    verify(constants.ProcurementStatusFulfilled,constants.OrderStatusDelivered,1)
    if err:=svc.HandleUpstreamCallback(proc.ID,"refunded",nil);err!=nil{t.Fatal(err)}
    if err:=svc.HandleUpstreamCallback(proc.ID,"partially_refunded",nil);err!=nil{t.Fatal(err)}
    if err:=svc.HandleUpstreamCallback(proc.ID,"delivered",uf);err!=nil{t.Fatal(err)}
    verify(constants.ProcurementStatusRefunded,constants.OrderStatusDelivered,1)
}

func TestProcurementIndependentTerminalRaces(t *testing.T){
    for _,scenario:=range []string{"local-write-failure","local-canceled","late-cancellation","late-partial-refund"}{
        t.Run(scenario,func(t *testing.T){
            db:=setupProcurementTestDB(t)
            localStatus:=constants.OrderStatusFulfilling
            procStatus:=constants.ProcurementStatusAccepted
            if scenario=="local-canceled"{localStatus=constants.OrderStatusCanceled}
            if scenario=="late-cancellation"{localStatus=constants.OrderStatusDelivered;procStatus=constants.ProcurementStatusFulfilled}
            if scenario=="late-partial-refund"{localStatus=constants.OrderStatusCompleted;procStatus=constants.ProcurementStatusRefunded}
            order:=createProcTestOrder(t,db,"independent-"+scenario,localStatus,constants.FulfillmentTypeUpstream)
            proc:=createTestProcurementOrder(t,db,1,order.ID,order.OrderNo,procStatus)
            svc:=newTestProcurementService(db,NewSiteConnectionService(repository.NewSiteConnectionRepository(db),"fixture",t.TempDir()))
            uf:=&upstream.UpstreamFulfillment{Status:constants.FulfillmentStatusDelivered,Payload:"synthetic"}
            var err error
            switch scenario{
            case "local-write-failure":
                if err:=db.Exec("CREATE TRIGGER fail_independent_delivery BEFORE UPDATE OF status ON orders WHEN NEW.status = 'delivered' BEGIN SELECT RAISE(ABORT,'fixture failure'); END").Error;err!=nil{t.Fatal(err)}
                err=svc.HandleUpstreamCallback(proc.ID,"delivered",uf)
                if err==nil{t.Error("reported failed local write as success")}
            case "local-canceled":
                err=svc.HandleUpstreamCallback(proc.ID,"delivered",uf)
                if err==nil{t.Error("accepted delivery to canceled order")}
            case "late-cancellation":
                err=svc.HandleUpstreamCallback(proc.ID,"canceled",nil)
                if err!=nil{t.Error(err)}
            case "late-partial-refund":
                err=svc.HandleUpstreamCallback(proc.ID,"partially_refunded",nil)
                if err!=nil{t.Error(err)}
            }
            var po models.ProcurementOrder;var o models.Order;var count int64
            if err:=db.First(&po,proc.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.First(&o,order.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.Model(&models.Fulfillment{}).Where("order_id = ?",order.ID).Count(&count).Error;err!=nil{t.Fatal(err)}
            if po.Status!=procStatus||o.Status!=localStatus||count!=0{t.Fatalf("terminal state mutated: %s/%s/%d",po.Status,o.Status,count)}
        })
    }
}
