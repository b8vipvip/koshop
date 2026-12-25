package service

import(
    "encoding/json"
    "io"
    "net/http"
    "strings"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)
func TestCallbackWorkerUsesStableEventIDAndDoesNotLoseNewerGeneration(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{})
    if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)};pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.User{},&models.ApiCredential{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"ci-outbox@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    creds:=repository.NewApiCredentialRepository(db)
    approved:=time.Now().Add(-time.Hour)
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"ci-outbox-key",ApiSecret:"ci-outbox-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true,ApprovedAt:&approved}
    if err:=creds.Create(cred);err!=nil{t.Fatal(err)}
    refs:=repository.NewDownstreamOrderRefRepository(db)
    ref:=&models.DownstreamOrderRef{ID:1,OrderID:2,ApiCredentialID:cred.ID,CallbackURL:"https://origin.example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
    if err:=refs.Create(ref);err!=nil{t.Fatal(err)}
    orders:=&callbackOrderFixture{row:models.Order{ID:2,UserID:user.ID,OrderNo:"ci-original",Status:constants.OrderStatusPendingPayment}}
    svc:=NewDownstreamCallbackService(refs,orders,creds,nil)
    var seen []string
    svc.httpClient=&http.Client{Transport:callbackTransportFixture(func(r *http.Request)(*http.Response,error){
        var body callbackRequest
        if err:=json.NewDecoder(r.Body).Decode(&body);err!=nil{t.Fatal(err)}
        if body.EventID==""||r.Header.Get("Idempotency-Key")!=body.EventID{t.Fatal("stable signed event identity missing")}
        seen=append(seen,body.EventID)
        status:=http.StatusOK
        if len(seen)==1{status=http.StatusBadGateway}
        if len(seen)==2{
            orders.row.Status=constants.OrderStatusPaid
            svc.EnqueueCallback(2)
        }
        return &http.Response{StatusCode:status,Header:make(http.Header),Body:io.NopCloser(strings.NewReader(`{"ok":true}`)),Request:r},nil
    })}
    legacy:=&models.DownstreamOrderRef{ID:3,OrderID:3,ApiCredentialID:cred.ID,CallbackURL:"https://origin.example.invalid/legacy",CallbackStatus:constants.CallbackStatusSent}
    if err:=refs.Create(legacy);err!=nil{t.Fatal(err)}
    if err:=svc.SendCallback(legacy.ID);err!=nil||len(seen)!=0{t.Fatal("obsolete legacy sent job was revived")}
    savedLegacy,err:=refs.GetByID(legacy.ID);if err!=nil||savedLegacy==nil||savedLegacy.CallbackRevision!=0||savedLegacy.CallbackStatus!=constants.CallbackStatusSent{t.Fatal("historical terminal record restaged")}
    svc.EnqueueCallback(2)
    if err:=svc.SendCallback(1,1);err!=nil{t.Fatal(err)}
    if len(seen)!=1{t.Fatal("first due event not attempted")}
    if err:=svc.SendCallback(1,1);err!=nil||len(seen)!=1{t.Fatal("early retry bypassed due deadline")}
    if err:=db.Model(&models.DownstreamOrderRef{}).Where("id = ?",1).UpdateColumn("callback_next_at",time.Now().Add(-time.Second)).Error;err!=nil{t.Fatal(err)}
    if err:=svc.SendCallback(1,1);err!=nil{t.Fatal(err)}
    if len(seen)!=2||seen[0]!=seen[1]{t.Fatal("same-event retry changed its identity")}
    current,err:=refs.GetByID(1)
    if err!=nil||current==nil||current.CallbackRevision!=2||current.CallbackStatus!=constants.CallbackStatusPending{t.Fatal("old success lost newer event")}
    if err:=svc.SendCallback(1,1);err!=nil||len(seen)!=2{t.Fatal("obsolete job resent")}
    if err:=svc.SendCallback(1,2);err!=nil{t.Fatal(err)}
    if len(seen)!=3||seen[2]==seen[1]{t.Fatal("new event not sent with distinct identity")}
    svc.EnqueueCallback(2)
    if err:=svc.SendCallback(1,2);err!=nil||len(seen)!=3{t.Fatal("sent event duplicated")}
    current,err=refs.GetByID(1)
    if err!=nil||current==nil||current.CallbackRevision!=2||current.CallbackStatus!=constants.CallbackStatusSent{t.Fatal("terminal event not persisted")}
}
