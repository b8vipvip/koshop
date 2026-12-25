package service

import(
    "errors"
    "net/http"
    "io"
    "strings"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

type callbackRefFixture struct{
    repository.DownstreamOrderRefRepository
    row models.DownstreamOrderRef
}
func (r *callbackRefFixture)GetByID(id uint)(*models.DownstreamOrderRef,error){ref:=r.row;return &ref,nil}
func (r *callbackRefFixture)Update(ref *models.DownstreamOrderRef)error{r.row=*ref;return nil}
type callbackOrderFixture struct{
    repository.OrderRepository
    row models.Order
}
func (r *callbackOrderFixture)GetByID(id uint)(*models.Order,error){order:=r.row;return &order,nil}

type callbackTransportFixture func(*http.Request)(*http.Response,error)
func (f callbackTransportFixture)RoundTrip(r *http.Request)(*http.Response,error){return f(r)}

func TestDownstreamCallbackRejectsRetiredCredentialAndRedirect(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.User{},&models.ApiCredential{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"callback-fixture@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    repo:=repository.NewApiCredentialRepository(db)
    approved:=time.Now().Add(-time.Hour)
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"synthetic-key",ApiSecret:"synthetic-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true,ApprovedAt:&approved}
    if err:=repo.Create(cred);err!=nil{t.Fatal(err)}
    forwarded,received:=0,0
    origin:="https://origin.example.invalid/callback"
    sink:="https://sink.example.invalid/callback"
    refRepo:=repository.NewDownstreamOrderRefRepository(db)
    ref:=&models.DownstreamOrderRef{ID:1,OrderID:2,ApiCredentialID:cred.ID,CallbackURL:origin,CallbackStatus:constants.CallbackStatusPending,CreatedAt:time.Now()}
    if err:=refRepo.Create(ref);err!=nil{t.Fatal(err)}
    orderRepo:=&callbackOrderFixture{row:models.Order{ID:2,UserID:user.ID,Status:constants.OrderStatusPendingPayment}}
    svc:=NewDownstreamCallbackService(refRepo,orderRepo,repo,nil)
    // No actual network. Synthetic public HTTPS URL and a fixture transport
    // preserve the redirect check independently of DNS filtering.
    svc.httpClient=&http.Client{Transport:callbackTransportFixture(func(r *http.Request)(*http.Response,error){
        response:=&http.Response{StatusCode:http.StatusTemporaryRedirect,Header:http.Header{"Location":[]string{sink}},Body:io.NopCloser(strings.NewReader("redirect")),Request:r}
        if r.URL.String()==origin{received++}else{forwarded++}
        return response,nil
    })}
    if err:=svc.SendCallback(1);err!=nil{t.Fatal(err)}
    saved,err:=refRepo.GetByID(1)
    if err!=nil||saved==nil||received!=1||forwarded!=0||saved.CallbackStatus==constants.CallbackStatusSent||saved.CallbackRetryCount!=1{t.Fatal("redirect counted as delivery or forwarded signed payload")}
    if err:=db.Model(&models.DownstreamOrderRef{}).Where("id = ?",1).UpdateColumn("callback_url","http://origin.example.invalid/callback").Error;err!=nil{t.Fatal(err)}
    svc.EnqueueCallback(2)
    if err:=svc.SendCallback(1);err==nil||received!=1{t.Fatal("cleartext callback reached transport")}
    if err:=db.Model(&models.DownstreamOrderRef{}).Where("id = ?",1).UpdateColumn("callback_url","https://127.0.0.1/callback").Error;err!=nil{t.Fatal(err)}
    svc.EnqueueCallback(2)
    if err:=svc.SendCallback(1);err==nil||received!=1{t.Fatal("private callback reached transport")}
    if err:=db.Model(&models.DownstreamOrderRef{}).Where("id = ?",1).UpdateColumn("callback_url",origin).Error;err!=nil{t.Fatal(err)}
    svc.EnqueueCallback(2)
    current,err:=repo.GetByID(cred.ID);if err!=nil{t.Fatal(err)}
    next:=*current;next.IsActive=false
    if ok,err:=repo.UpdateIfCurrent(current,&next,false);err!=nil||!ok{t.Fatal("synthetic revoke failed")}
    if err:=svc.SendCallback(1);!errors.Is(err,ErrDownstreamCallbackAuthority)||received!=1{t.Fatal("retired credential produced delivery")}
}
