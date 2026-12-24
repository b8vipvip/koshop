package service

import (
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/pquerna/otp/totp"
    "gorm.io/gorm"
)
type disableUserRaceRepo struct {
    repository.UserRepository
    beforeClear func()
}
func (r *disableUserRaceRepo) ClearTOTPIfCurrent(id uint,version uint64,enabledAt time.Time,secret string)(bool,error){
    if r.beforeClear!=nil{r.beforeClear()}
    return r.UserRepository.ClearTOTPIfCurrent(id,version,enabledAt,secret)
}
func TestUserDisableCannotClearReplacementEnrollment(t *testing.T){
    svc,repo,db:=newUserTOTPTestService(t)
    user:=createUserTOTPTestUser(t,repo,"disable-race@example.invalid")
    setup,err:=svc.Setup(user.ID,user.TokenVersion);if err!=nil{t.Fatal(err)}
    code,err:=totp.GenerateCode(setup.Secret,time.Now());if err!=nil{t.Fatal(err)}
    if _,err:=svc.Enable(user.ID,user.TokenVersion,code);err!=nil{t.Fatal(err)}
    version:=currentUserChallengeVersion(t,repo,user.ID)
    svc.userRepo=&disableUserRaceRepo{UserRepository:repo,beforeClear:func(){
        if err:=db.Model(&models.User{}).Where("id = ?",user.ID).Updates(map[string]interface{}{"totp_secret":"synthetic-new-generation","totp_enabled_at":time.Now().Add(time.Second),"token_version":gorm.Expr("token_version + 1")}).Error;err!=nil{t.Fatal(err)}
    }}
    if err:=svc.Disable(user.ID,version,code,false);!errors.Is(err,ErrInvalidCredentials){t.Fatal("stale disable accepted")}
    current,err:=repo.GetByID(user.ID)
    if err!=nil||current==nil||current.TOTPEnabledAt==nil||current.TOTPSecret!="synthetic-new-generation"{t.Fatal("replacement enrollment removed")}
}
func TestAdminRegenerateRejectsRetiredRequest(t *testing.T){
    svc,repo,db:=newTOTPTestService(t)
    admin:=createTOTPTestAdmin(t,repo,"regen-retired")
    setup,err:=svc.Setup(admin.ID,admin.TokenVersion);if err!=nil{t.Fatal(err)}
    code,err:=totp.GenerateCode(setup.Secret,time.Now());if err!=nil{t.Fatal(err)}
    if _,err:=svc.Enable(admin.ID,admin.TokenVersion,code);err!=nil{t.Fatal(err)}
    if err:=db.Model(&models.Admin{}).Where("id = ?",admin.ID).UpdateColumn("token_version",gorm.Expr("token_version + 1")).Error;err!=nil{t.Fatal(err)}
    if codes,err:=svc.RegenerateRecoveryCodes(admin.ID,admin.TokenVersion,code);codes!=nil||!errors.Is(err,ErrInvalidCredentials){t.Fatal("retired request received recovery material")}
}
