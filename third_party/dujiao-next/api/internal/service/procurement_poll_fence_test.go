package service

import (
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
)

func TestProcurementPollCannotRestoreTerminalStateOrDuplicateRetry(t *testing.T) {
    db:=setupProcurementTestDB(t)
    repo:=repository.NewProcurementOrderRepository(db)
    for _,terminal:=range []string{constants.ProcurementStatusFulfilled,constants.ProcurementStatusCanceled,constants.ProcurementStatusRefunded,constants.ProcurementStatusPartiallyRefunded}{
        order:=createProcTestOrder(t,db,"poll-"+terminal,constants.OrderStatusFulfilling,constants.FulfillmentTypeUpstream)
        po:=createTestProcurementOrder(t,db,1,order.ID,order.OrderNo,constants.ProcurementStatusAccepted)
        if err:=db.Model(po).Updates(map[string]interface{}{"upstream_order_id":uint(88),"upstream_order_no":"remote"}).Error;err!=nil{t.Fatal(err)}
        var before models.ProcurementOrder
        if err:=db.First(&before,po.ID).Error;err!=nil{t.Fatal(err)}
        if err:=repo.UpdateStatus(po.ID,terminal,nil);err!=nil{t.Fatal(err)}
        if ok,err:=repo.AdvanceAcceptedPollIfCurrent(&before,time.Now());err!=nil||ok{t.Fatalf("stale %s poll: %v %v",terminal,ok,err)}
        var current models.ProcurementOrder
        if err:=db.First(&current,po.ID).Error;err!=nil{t.Fatal(err)}
        if current.Status!=terminal||current.RetryCount!=0{t.Fatal("terminal state changed")}
    }
    order:=createProcTestOrder(t,db,"poll-current",constants.OrderStatusFulfilling,constants.FulfillmentTypeUpstream)
    po:=createTestProcurementOrder(t,db,1,order.ID,order.OrderNo,constants.ProcurementStatusAccepted)
    if err:=db.Model(po).Updates(map[string]interface{}{"upstream_order_id":uint(88),"upstream_order_no":"remote"}).Error;err!=nil{t.Fatal(err)}
    var before models.ProcurementOrder
    if err:=db.First(&before,po.ID).Error;err!=nil{t.Fatal(err)}
    if ok,err:=repo.AdvanceAcceptedPollIfCurrent(&before,time.Now());err!=nil||!ok{t.Fatalf("fresh poll rejected: %v %v",ok,err)}
    if ok,err:=repo.AdvanceAcceptedPollIfCurrent(&before,time.Now());err!=nil||ok{t.Fatalf("duplicate poll accepted: %v %v",ok,err)}
    var current models.ProcurementOrder
    if err:=db.First(&current,po.ID).Error;err!=nil{t.Fatal(err)}
    if current.RetryCount!=1||current.Status!=constants.ProcurementStatusAccepted{t.Fatal("incorrect retry state")}
}
