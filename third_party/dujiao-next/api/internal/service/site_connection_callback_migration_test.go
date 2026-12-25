package service

import(
    "errors"
    "net/http"
    "net/http/httptest"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
)

func TestSiteConnectionCallbackMigrationCanClearAndDoesNotOverwriteOmittedValue(t *testing.T){
    svc,repo:=setupSiteConnectionAuthority(t)
    input:=CreateConnectionInput{Name:"ci",BaseURL:"https://upstream.example.invalid",ApiKey:"fixture",ApiSecret:"synthetic",CallbackURL:"http://example.invalid/callback"}
    if conn,err:=svc.Create(input);conn!=nil||!errors.Is(err,ErrConnectionInvalid){t.Fatal("cleartext callback accepted")}
    input.CallbackURL="https://127.0.0.1/callback"
    if conn,err:=svc.Create(input);conn!=nil||!errors.Is(err,ErrConnectionInvalid){t.Fatal("private callback accepted")}
    input.CallbackURL="https://public.example.invalid/callback"
    conn,err:=svc.Create(input)
    if err!=nil||conn==nil{t.Fatal(err)}
    if updated,err:=svc.Update(conn.ID,UpdateConnectionInput{Name:"new"});err!=nil||updated.CallbackURL!=input.CallbackURL{t.Fatal("omitted callback changed")}
    bad:="http://public.example.invalid/callback"
    if updated,err:=svc.Update(conn.ID,UpdateConnectionInput{Name:"must-not-commit",CallbackURL:&bad});updated!=nil||!errors.Is(err,ErrConnectionInvalid){t.Fatal("invalid edit accepted")}
    actual,err:=repo.GetByID(conn.ID);if err!=nil||actual==nil||actual.Name!="new"||actual.CallbackURL!=input.CallbackURL{t.Fatal("invalid update committed")}
    empty:=""
    if updated,err:=svc.Update(conn.ID,UpdateConnectionInput{CallbackURL:&empty});err!=nil||updated.CallbackURL!=""{t.Fatal("explicit empty did not clear callback")}
    if err:=validateConnectionCallbackURL("");err!=nil{t.Fatal("polling fallback rejected")}
    if err:=validateConnectionCallbackURL("https://example.invalid:8443/callback");!errors.Is(err,ErrConnectionInvalid){t.Fatal("nonstandard callback accepted")}
}

func TestProcurementInvalidLegacyCallbackDoesNotSendOrRejectOrder(t *testing.T){
    db:=setupProcurementTestDB(t)
    calls:=0
    server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){calls++;w.WriteHeader(http.StatusBadRequest)}))
    defer server.Close()
    connSvc:=NewSiteConnectionService(repository.NewSiteConnectionRepository(db),"synthetic",t.TempDir())
    conn,err:=connSvc.Create(CreateConnectionInput{Name:"ci",BaseURL:server.URL,ApiKey:"fixture",ApiSecret:"synthetic"})
    if err!=nil||conn==nil{t.Fatal(err)}
    if err:=db.Model(&models.SiteConnection{}).Where("id = ?",conn.ID).UpdateColumn("callback_url","http://legacy.example.invalid/callback").Error;err!=nil{t.Fatal(err)}
    order:=createProcTestOrder(t,db,"ci-legacy-callback",constants.OrderStatusFulfilling,constants.FulfillmentTypeUpstream)
    proc:=createTestProcurementOrder(t,db,conn.ID,order.ID,order.OrderNo,"pending")
    svc:=newTestProcurementService(db,connSvc)
    if err:=svc.SubmitToUpstream(proc.ID);!errors.Is(err,ErrConnectionInvalid)||calls!=0{t.Fatalf("invalid callback attempted upstream: %v",err)}
    var current models.ProcurementOrder
    if err:=db.First(&current,proc.ID).Error;err!=nil||current.Status!="pending"{t.Fatal("uncertain procurement falsely rejected")}
    var local models.Order
    if err:=db.First(&local,order.ID).Error;err!=nil||local.Status!=constants.OrderStatusFulfilling{t.Fatal("local order state changed")}
}
