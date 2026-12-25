package service

import(
    "errors"
    "net/http"
    "net/http/httptest"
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

func TestDownstreamCallbackRejectsRetiredCredentialAndRedirect(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.User{},&models.ApiCredential{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"callback-fixture@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    repo:=repository.NewApiCredentialRepository(db)
    approved:=time.Now().Add(-time.Hour)
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"synthetic-key",ApiSecret:"synthetic-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true,ApprovedAt:&approved}
    if err:=repo.Create(cred);err!=nil{t.Fatal(err)}
    forwarded,received:=0,0
    sink:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){forwarded++;w.WriteHeader(200)}));defer sink.Close()
    origin:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){received++;w.Header().Set("Location",sink.URL);w.WriteHeader(http.StatusTemporaryRedirect)}));defer origin.Close()
    refRepo:=&callbackRefFixture{row:models.DownstreamOrderRef{ID:1,OrderID:2,ApiCredentialID:cred.ID,CallbackURL:origin.URL,CallbackStatus:constants.CallbackStatusPending,CreatedAt:time.Now()}}
    orderRepo:=&callbackOrderFixture{row:models.Order{ID:2,UserID:user.ID,Status:constants.OrderStatusPendingPayment}}
    svc:=NewDownstreamCallbackService(refRepo,orderRepo,repo,nil)
    if err:=svc.SendCallback(1);err!=nil{t.Fatal(err)}
    if received!=1||forwarded!=0||refRepo.row.CallbackStatus==constants.CallbackStatusSent||refRepo.row.CallbackRetryCount!=1{t.Fatal("redirect counted as delivery or forwarded signed payload")}
    current,err:=repo.GetByID(cred.ID);if err!=nil{t.Fatal(err)}
    next:=*current;next.IsActive=false
    if ok,err:=repo.UpdateIfCurrent(current,&next,false);err!=nil||!ok{t.Fatal("synthetic revoke failed")}
    if err:=svc.SendCallback(1);!errors.Is(err,ErrDownstreamCallbackAuthority)||received!=1{t.Fatal("retired credential produced delivery")}
}
