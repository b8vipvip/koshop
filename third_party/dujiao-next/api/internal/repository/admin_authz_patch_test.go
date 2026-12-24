package repository

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupAdminPatchTest(t *testing.T) (*GormAdminRepository,*gorm.DB) {
	t.Helper()
	db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{})
	if err!=nil{t.Fatal(err)}
	pool,err:=db.DB();if err!=nil{t.Fatal(err)}
	pool.SetMaxOpenConns(1)
	t.Cleanup(func(){_ = pool.Close()})
	if err:=db.AutoMigrate(&models.Admin{});err!=nil{t.Fatal(err)}
	return NewAdminRepository(db),db
}
func TestAdminAuthzPatchPreservesConcurrentSecondFactorState(t *testing.T) {
	repo,db:=setupAdminPatchTest(t)
	admin:=&models.Admin{Username:"synthetic-name",PasswordHash:"synthetic-hash",IsSuper:false}
	if err:=repo.Create(admin);err!=nil{t.Fatal(err)}
	now:=time.Now()
	if err:=db.Model(&models.Admin{}).Where("id = ?",admin.ID).Updates(map[string]interface{}{"totp_secret":"synthetic-unrelated", "totp_enabled_at":now,"last_login_at":now}).Error;err!=nil{t.Fatal(err)}
	newName:="synthetic-renamed"
	ok,err:=repo.UpdateAuthzFieldsIfCurrent(admin.ID,admin.TokenVersion,admin.Username,admin.IsSuper,AdminAuthzPatch{Username:&newName},time.Now())
	if err!=nil||!ok{t.Fatal("current patch rejected")}
	current,err:=repo.GetByID(admin.ID)
	if err!=nil||current==nil||current.Username!=newName||current.TOTPEnabledAt==nil||current.TOTPSecret!="synthetic-unrelated"||current.LastLoginAt==nil{t.Fatal("patch overwrote unrelated state")}
}
func TestAdminAuthzPatchRejectsStalePrivilegeSnapshot(t *testing.T) {
	repo,db:=setupAdminPatchTest(t)
	admin:=&models.Admin{Username:"synthetic-privilege",PasswordHash:"synthetic-old",IsSuper:true}
	if err:=repo.Create(admin);err!=nil{t.Fatal(err)}
	if err:=db.Model(&models.Admin{}).Where("id = ?",admin.ID).Update("is_super",false).Error;err!=nil{t.Fatal(err)}
	hash:="synthetic-new"
	if ok,err:=repo.UpdateAuthzFieldsIfCurrent(admin.ID,admin.TokenVersion,admin.Username,admin.IsSuper,AdminAuthzPatch{PasswordHash:&hash},time.Now());err!=nil||ok{t.Fatal("stale privilege snapshot was accepted")}
	current,err:=repo.GetByID(admin.ID)
	if err!=nil||current==nil||current.IsSuper||current.PasswordHash!=admin.PasswordHash{t.Fatal("stale patch restored privileges or changed credentials")}
}
func TestProtectedAdminCannotBeRenamedOrDemoted(t *testing.T) {
	repo,_:=setupAdminPatchTest(t)
	admin:=&models.Admin{Username:ProtectedAdminUsername,PasswordHash:"synthetic-hash",IsSuper:true}
	if err:=repo.Create(admin);err!=nil{t.Fatal(err)}
	newName:="synthetic-other"
	demote:=false
	for _,patch:=range []AdminAuthzPatch{{Username:&newName},{IsSuper:&demote},{Username:&newName,IsSuper:&demote}}{
		if ok,err:=repo.UpdateAuthzFieldsIfCurrent(admin.ID,admin.TokenVersion,admin.Username,admin.IsSuper,patch,time.Now());ok||!errors.Is(err,ErrAdminIdentityProtected){t.Fatal("protected identity patch accepted")}
	}
	current,err:=repo.GetByID(admin.ID)
	if err!=nil||current==nil||current.Username!=ProtectedAdminUsername||!current.IsSuper{t.Fatal("protected admin state changed")}
}
