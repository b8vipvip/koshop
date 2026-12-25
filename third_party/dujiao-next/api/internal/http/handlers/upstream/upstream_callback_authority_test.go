package upstream

import (
    "bytes"
    "encoding/json"
    "net/http"
    "net/http/httptest"
    "strconv"
    "testing"
    "time"

    "github.com/dujiao-next/internal/config"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/crypto"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/provider"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/service"
    upstreamadapter "github.com/dujiao-next/internal/upstream"
    "github.com/gin-gonic/gin"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

func TestSignedProcurementCallbackRequiresExactConnectionAndRemoteOrder(t *testing.T) {
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{DisableForeignKeyConstraintWhenMigrating:true})
    if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.SiteConnection{},&models.ProcurementOrder{},&models.Order{},&models.OrderItem{},&models.Fulfillment{});err!=nil{t.Fatal(err)}
    conns:=repository.NewSiteConnectionRepository(db)
    orders:=repository.NewOrderRepository(db)
    proc:=repository.NewProcurementOrderRepository(db)
    const appKey="fixture-app"
    connSvc:=service.NewSiteConnectionService(conns,appKey,"")
    newConn:=func(key,secret string)*models.SiteConnection{
        t.Helper()
        ciphertext,err:=crypto.Encrypt(crypto.DeriveKey(appKey),secret);if err!=nil{t.Fatal(err)}
        c:=&models.SiteConnection{Name:"fixture",ApiKey:key,ApiSecret:ciphertext,BaseURL:"https://example.invalid",Status:constants.ConnectionStatusActive}
        if err:=conns.Create(c);err!=nil{t.Fatal(err)};return c
    }
    a:=newConn("shared-key","fixture-secret-a")
    b:=newConn("shared-key","fixture-secret-b")
    local:=&models.Order{OrderNo:"local-b",Status:constants.OrderStatusFulfilling,Currency:"CNY"}
    if err:=orders.Create(local,nil);err!=nil{t.Fatal(err)}
    po:=&models.ProcurementOrder{ConnectionID:b.ID,LocalOrderID:local.ID,LocalOrderNo:local.OrderNo,UpstreamOrderID:77,UpstreamOrderNo:"remote-b",Status:"accepted"}
    if err:=proc.Create(po);err!=nil{t.Fatal(err)}
    svc:=service.NewProcurementOrderService(proc,orders,repository.NewFulfillmentRepository(db),nil,nil,connSvc,nil,nil,config.EmailConfig{},nil)
    h:=New(&provider.Container{SiteConnectionRepo:conns,SiteConnectionService:connSvc,ProcurementOrderService:svc},nil)
    gin.SetMode(gin.TestMode)
    dispatch:=func(key,secret string,payload callbackPayload)bool{
        t.Helper()
        body,err:=json.Marshal(payload);if err!=nil{t.Fatal(err)}
        w:=httptest.NewRecorder()
        c,_:=gin.CreateTestContext(w)
        c.Request=httptest.NewRequest(http.MethodPost,"/api/v1/upstream/callback",bytes.NewReader(body))
        c.Request.Header.Set("Content-Type","application/json")
        now:=time.Now().Unix()
        c.Request.Header.Set(upstreamadapter.HeaderApiKey,key)
        c.Request.Header.Set(upstreamadapter.HeaderTimestamp,strconv.FormatInt(now,10))
        c.Request.Header.Set(upstreamadapter.HeaderSignature,upstreamadapter.Sign(secret,"POST","/api/v1/upstream/callback",now,body))
        h.HandleCallback(c)
        var reply struct{OK bool `json:"ok"`}
        if err:=json.Unmarshal(w.Body.Bytes(),&reply);err!=nil{t.Fatal(err)}
        return reply.OK
    }
    valid:=callbackPayload{OrderID:77,OrderNo:"remote-b",DownstreamOrderNo:"local-b",Status:"refunded"}
    rejected:=func(key,secret string,payload callbackPayload){
        t.Helper()
        if dispatch(key,secret,payload){t.Fatal("invalid callback accepted")}
        var current models.ProcurementOrder
        if err:=db.First(&current,po.ID).Error;err!=nil{t.Fatal(err)}
        if current.Status!="accepted"{t.Fatal("unrelated procurement changed")}
    }
    rejected(a.ApiKey,"fixture-secret-a",valid)
    bad:=valid;bad.OrderID=78;rejected(b.ApiKey,"fixture-secret-b",bad)
    bad=valid;bad.OrderNo="remote-a";rejected(b.ApiKey,"fixture-secret-b",bad)
    bad=valid;bad.DownstreamOrderNo="unknown";rejected(b.ApiKey,"fixture-secret-b",bad)
    rejected("wrong-key","fixture-secret-b",valid)
    // An invalid encrypted value must not become a valid signing secret.
    if err:=db.Model(b).Update("api_secret","invalid-ciphertext").Error;err!=nil{t.Fatal(err)}
    rejected(b.ApiKey,"invalid-ciphertext",valid)
    enc,err:=crypto.Encrypt(crypto.DeriveKey(appKey),"fixture-secret-b");if err!=nil{t.Fatal(err)}
    if err:=db.Model(b).Update("api_secret",enc).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(b).Update("status","disabled").Error;err!=nil{t.Fatal(err)}
    rejected(b.ApiKey,"fixture-secret-b",valid)
    if err:=db.Model(b).Update("status",constants.ConnectionStatusActive).Error;err!=nil{t.Fatal(err)}
    if !dispatch(b.ApiKey,"fixture-secret-b",valid){t.Fatal("exact connection callback denied")}
    var current models.ProcurementOrder
    if err:=db.First(&current,po.ID).Error;err!=nil{t.Fatal(err)}
    if current.Status!=constants.ProcurementStatusRefunded{t.Fatal("expected valid refund state")}
}

func TestUnboundProcurementCallbackDoesNotEstablishRemoteIdentity(t *testing.T) {
    order:=&models.ProcurementOrder{ConnectionID:1,LocalOrderID:1,LocalOrderNo:"local"}
    p:=callbackPayload{DownstreamOrderNo:"local",OrderID:1,OrderNo:"remote"}
    if callbackMatchesProcurement(order,p){t.Fatal("unbound identity accepted")}
    order.UpstreamOrderID=1
    if !callbackMatchesProcurement(order,p){t.Fatal("stored ID denied")}
    order.UpstreamOrderNo="other"
    if callbackMatchesProcurement(order,p){t.Fatal("conflicting stored number accepted")}
}
