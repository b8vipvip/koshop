package router

import(
    "net/http"
    "net/http/httptest"
    "strconv"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/upstream"
    "github.com/gin-gonic/gin"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)
type upstreamAuthorityRaceRepo struct{
    repository.ApiCredentialRepository
    beforeUse func(*models.ApiCredential)
}
func (r *upstreamAuthorityRaceRepo) RecordUseIfCurrent(before *models.ApiCredential,at time.Time)(bool,error){
    if r.beforeUse!=nil{r.beforeUse(before)}
    return r.ApiCredentialRepository.RecordUseIfCurrent(before,at)
}

func TestUpstreamAuthRejectsCredentialRetiredAfterSignatureRead(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.User{},&models.ApiCredential{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"upstream-fixture@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    repo:=repository.NewApiCredentialRepository(db)
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"synthetic-key",ApiSecret:"synthetic-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true}
    if err:=repo.Create(cred);err!=nil{t.Fatal(err)}
    wrapped:=&upstreamAuthorityRaceRepo{ApiCredentialRepository:repo}
    handlerCalls:=0
    engine:=gin.New()
    engine.POST("/synthetic",UpstreamAPIAuthMiddleware(wrapped),func(c *gin.Context){handlerCalls++;c.Status(200)})
    request:=func()int{
        now:=time.Now().Unix()
        req:=httptest.NewRequest(http.MethodPost,"/synthetic",nil)
        req.Header.Set(upstream.HeaderApiKey,cred.ApiKey)
        req.Header.Set(upstream.HeaderTimestamp,strconv.FormatInt(now,10))
        req.Header.Set(upstream.HeaderSignature,upstream.Sign(cred.ApiSecret,http.MethodPost,"/synthetic",now,nil))
        recorder:=httptest.NewRecorder();engine.ServeHTTP(recorder,req);return recorder.Code
    }
    if got:=request();got!=200||handlerCalls!=1{t.Fatalf("initial request status=%d calls=%d",got,handlerCalls)}
    wrapped.beforeUse=func(before *models.ApiCredential){
        retired:=*before;retired.ApiSecret="synthetic-new";retired.IsActive=false
        if ok,err:=repo.UpdateIfCurrent(before,&retired,false);err!=nil||!ok{t.Fatal("synthetic retire failed")}
    }
    if got:=request();got!=403||handlerCalls!=1{t.Fatalf("retired request status=%d calls=%d",got,handlerCalls)}
    saved,err:=repo.GetByID(cred.ID)
    if err!=nil||saved==nil||saved.IsActive||saved.ApiSecret!="synthetic-new"{t.Fatal("retired credential restored")}
}
