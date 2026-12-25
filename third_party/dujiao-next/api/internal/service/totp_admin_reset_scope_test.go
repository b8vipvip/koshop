package service

import (
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
)

func TestAdminResetCannotUseDemotedOrRetiredOperatorOrOldTarget(t *testing.T){
    svc,repo,db:=newTOTPTestService(t)
    actor:=&models.Admin{Username:"ci-super",PasswordHash:"synthetic",IsSuper:true,TokenVersion:2}
    if err:=repo.Create(actor);err!=nil{t.Fatal(err)}
    at:=time.Now().UTC().Truncate(time.Second)
    target:=&models.Admin{Username:"ci-target",PasswordHash:"synthetic",TOTPSecret:"ci-old",TOTPEnabledAt:&at,TokenVersion:5}
    if err:=repo.Create(target);err!=nil{t.Fatal(err)}
    before,err:=repo.GetByID(target.ID);if err!=nil||before==nil{t.Fatal(err)}
    if err:=svc.AdminReset(actor.ID,1,target.ID);!errors.Is(err,ErrInvalidCredentials){t.Fatalf("retired actor accepted: %v",err)}
    if err:=db.Model(&models.Admin{}).Where("id = ?",actor.ID).UpdateColumn("is_super",false).Error;err!=nil{t.Fatal(err)}
    if err:=svc.AdminReset(actor.ID,2,target.ID);!errors.Is(err,ErrInvalidCredentials){t.Fatalf("demoted actor accepted: %v",err)}
    if err:=db.Model(&models.Admin{}).Where("id = ?",actor.ID).UpdateColumn("is_super",true).Error;err!=nil{t.Fatal(err)}
    newer:=at.Add(time.Minute)
    if err:=db.Model(&models.Admin{}).Where("id = ?",target.ID).Updates(map[string]interface{}{"totp_secret":"ci-new","totp_enabled_at":newer,"token_version":6}).Error;err!=nil{t.Fatal(err)}
    if ok,err:=repo.ResetTOTPByAdminIfCurrent(actor.ID,2,before);err!=nil||ok{t.Fatalf("stale target cleared: %v",err)}
    current,err:=repo.GetByID(target.ID);if err!=nil||current==nil||current.TOTPSecret!="ci-new"||current.TokenVersion!=6{t.Fatal("target replacement enrollment lost")}
    if err:=svc.AdminReset(actor.ID,2,target.ID);err!=nil{t.Fatal(err)}
    current,err=repo.GetByID(target.ID);if err!=nil||current==nil||current.TOTPEnabledAt!=nil||current.TokenVersion!=7{t.Fatal("current admin reset did not retire target tokens")}
}

func TestUserAdminResetCannotClearNewEnrollmentWithOldActorOrTarget(t *testing.T){
    svc,repo,db:=newUserTOTPTestService(t)
    at:=time.Now().UTC().Truncate(time.Second)
    target:=&models.User{Email:"ci-reset@example.invalid",PasswordHash:"synthetic",Status:"active",TOTPEnabledAt:&at,TOTPSecret:"ci-user-old",TokenVersion:4}
    if err:=repo.Create(target);err!=nil{t.Fatal(err)}
    before,err:=repo.GetByID(target.ID);if err!=nil||before==nil{t.Fatal(err)}
    if err:=db.Model(&models.Admin{}).Where("id = ?",1).UpdateColumn("token_version",1).Error;err!=nil{t.Fatal(err)}
    if reset,err:=svc.AdminResetUser2FA(1,0,target.ID);reset!=nil||!errors.Is(err,ErrInvalidCredentials){t.Fatalf("retired actor reset user: %v",err)}
    newer:=at.Add(time.Minute)
    if err:=db.Model(&models.User{}).Where("id = ?",target.ID).Updates(map[string]interface{}{"totp_enabled_at":newer,"totp_secret":"ci-user-new","token_version":5}).Error;err!=nil{t.Fatal(err)}
    if ok,err:=repo.ResetTOTPByAdminIfCurrent(1,1,before);err!=nil||ok{t.Fatalf("obsolete target reset accepted: %v",err)}
    current,err:=repo.GetByID(target.ID);if err!=nil||current==nil||current.TOTPSecret!="ci-user-new"||current.TokenVersion!=5{t.Fatal("replacement lost")}
    if reset,err:=svc.AdminResetUser2FA(1,1,target.ID);err!=nil||reset==nil{t.Fatalf("current user reset failed: %v",err)}
    current,err=repo.GetByID(target.ID);if err!=nil||current==nil||current.TOTPEnabledAt!=nil||current.TokenVersion!=6{t.Fatal("user token generation not retired")}
}
