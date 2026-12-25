package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/upstream"
)

func TestProcurementReceiptMutationChecksCurrentConnectionAndRemoteReference(t *testing.T){
    db:=setupProcurementTestDB(t)
    order:=createProcTestOrder(t,db,"scope-receipt",constants.OrderStatusFulfilling,constants.FulfillmentTypeUpstream)
    conn:=&models.SiteConnection{Name:"fixture",BaseURL:"https://example.invalid",ApiKey:"fixture",ApiSecret:"old-cipher",Protocol:constants.ConnectionProtocolDujiaoNext,Status:constants.ConnectionStatusActive}
    if err:=db.Create(conn).Error;err!=nil{t.Fatal(err)}
    po:=createTestProcurementOrder(t,db,conn.ID,order.ID,order.OrderNo,constants.ProcurementStatusAccepted)
    if err:=db.Model(po).Updates(map[string]interface{}{"upstream_order_id":uint(77),"upstream_order_no":"expected"}).Error;err!=nil{t.Fatal(err)}
    var before models.ProcurementOrder
    if err:=db.First(&before,po.ID).Error;err!=nil{t.Fatal(err)}
    snapshot:=*conn
    svc:=newTestProcurementService(db,NewSiteConnectionService(repository.NewSiteConnectionRepository(db),"fixture",t.TempDir()))
    verify:=func(){
        t.Helper()
        var current models.ProcurementOrder
        if err:=db.First(&current,po.ID).Error;err!=nil||current.Status!=constants.ProcurementStatusAccepted{t.Fatal("unauthorized receipt updated procurement")}
    }
    reject:=func(p *models.ProcurementOrder,c *models.SiteConnection){
        t.Helper()
        if err:=svc.HandleAuthorizedUpstreamCallback(p,c,"refunded",nil);!errors.Is(err,ErrProcurementCallbackAuthority){t.Fatalf("stale authority accepted: %v",err)}
        verify()
    }
    if err:=db.Model(conn).Update("api_secret","replacement").Error;err!=nil{t.Fatal(err)}
    reject(&before,&snapshot)
    if err:=db.First(conn,conn.ID).Error;err!=nil{t.Fatal(err)}
    snapshot=*conn
    if err:=db.Model(conn).Update("status","disabled").Error;err!=nil{t.Fatal(err)}
    reject(&before,&snapshot)
    if err:=db.Model(conn).Update("status",constants.ConnectionStatusActive).Error;err!=nil{t.Fatal(err)}
    if err:=db.First(conn,conn.ID).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(po).Update("upstream_order_no","different").Error;err!=nil{t.Fatal(err)}
    reject(&before,conn)
    if err:=db.First(&before,po.ID).Error;err!=nil{t.Fatal(err)}
    wrong:=&upstream.UpstreamOrderDetail{OrderID:before.UpstreamOrderID,OrderNo:"not-current",Status:"refunded"}
    if err:=svc.handleObservedProcurementCallback(&before,conn,wrong,"refunded");!errors.Is(err,ErrProcurementCallbackAuthority){t.Fatal("wrong remote order number accepted")}
    verify()
    if err:=svc.HandleAuthorizedUpstreamCallback(&before,conn,"refunded",nil);err!=nil{t.Fatalf("current receipt rejected: %v",err)}
    var current models.ProcurementOrder
    if err:=db.First(&current,po.ID).Error;err!=nil||current.Status!=constants.ProcurementStatusRefunded{t.Fatal("valid refund receipt missing")}
}
