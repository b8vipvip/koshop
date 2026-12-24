package repository

import (
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/glebarez/sqlite"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

func setupAdminUserPatchTest(t *testing.T) (*GormUserRepository,*gorm.DB) {
	t.Helper()
	db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{})
	if err!=nil{t.Fatal(err)}
	pool,err:=db.DB();if err!=nil{t.Fatal(err)}
	pool.SetMaxOpenConns(1)
	t.Cleanup(func(){_ = pool.Close()})
	if err:=db.AutoMigrate(&models.User{});err!=nil{t.Fatal(err)}
	return NewUserRepository(db),db
}
func TestAdminUserPatchPreservesUnrelatedFinancialAndSecurityState(t *testing.T) {
	repo,db:=setupAdminUserPatchTest(t)
	user:=&models.User{Email:"synthetic-edit@example.invalid",PasswordHash:"synthetic-hash",Status:constants.UserStatusActive}
	if err:=repo.Create(user);err!=nil{t.Fatal(err)}
	now:=time.Now()
	if err:=db.Model(&models.User{}).Where("id = ?",user.ID).Updates(map[string]interface{}{"total_spent":"10.25","totp_secret":"synthetic-unrelated","totp_enabled_at":now}).Error;err!=nil{t.Fatal(err)}
	note:="synthetic-note"
	ok,err:=repo.UpdateAdminUserIfCurrent(user.ID,user.TokenVersion,user.Email,user.Status,AdminUserPatch{AdminNote:&note},now)
	if err!=nil||!ok{t.Fatal("current patch rejected")}
	current,err:=repo.GetByID(user.ID)
	if err!=nil||current==nil||current.AdminNote!=note||current.TOTPEnabledAt==nil||current.TOTPSecret!="synthetic-unrelated"||!current.TotalSpent.Decimal.Equal(decimal.RequireFromString("10.25")){t.Fatal("patch overwrote unrelated fields")}
}
func TestAdminUserPatchRejectsRetiredStatusAndCredentialVersion(t *testing.T) {
	repo,db:=setupAdminUserPatchTest(t)
	user:=&models.User{Email:"synthetic-revoke@example.invalid",PasswordHash:"synthetic-old",Status:constants.UserStatusActive}
	if err:=repo.Create(user);err!=nil{t.Fatal(err)}
	if err:=db.Model(&models.User{}).Where("id = ?",user.ID).Updates(map[string]interface{}{"status":constants.UserStatusDisabled,"token_version":gorm.Expr("token_version + 1")}).Error;err!=nil{t.Fatal(err)}
	hash:="synthetic-new"
	if ok,err:=repo.UpdateAdminUserIfCurrent(user.ID,user.TokenVersion,user.Email,user.Status,AdminUserPatch{PasswordHash:&hash},time.Now());err!=nil||ok{t.Fatal("retired user snapshot accepted")}
	current,err:=repo.GetByID(user.ID)
	if err!=nil||current==nil||current.Status!=constants.UserStatusDisabled||current.PasswordHash!=user.PasswordHash||current.TokenVersion!=user.TokenVersion+1{t.Fatal("retired snapshot restored account")}
}
func TestAdminUserPatchDisablingAndPasswordRotationIncrementOnce(t *testing.T) {
	repo,_:=setupAdminUserPatchTest(t)
	user:=&models.User{Email:"synthetic-both@example.invalid",PasswordHash:"synthetic-old",Status:constants.UserStatusActive,PasswordSetupRequired:true}
	if err:=repo.Create(user);err!=nil{t.Fatal(err)}
	hash,disabled:="synthetic-new",constants.UserStatusDisabled
	ok,err:=repo.UpdateAdminUserIfCurrent(user.ID,user.TokenVersion,user.Email,user.Status,AdminUserPatch{PasswordHash:&hash,Status:&disabled},time.Now())
	if err!=nil||!ok{t.Fatal("valid combined patch rejected")}
	current,err:=repo.GetByID(user.ID)
	if err!=nil||current==nil||current.Status!=disabled||current.PasswordHash!=hash||current.PasswordSetupRequired||current.TokenVersion!=user.TokenVersion+1{t.Fatal("combined patch did not rotate exactly once")}
}
