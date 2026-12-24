package repository

import (
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupOAuthSnapshotTest(t *testing.T)(*GormUserOAuthIdentityRepository,*gorm.DB){
	t.Helper()
	db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
	pool,err:=db.DB();if err!=nil{t.Fatal(err)}
	pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
	if err:=db.AutoMigrate(&models.User{},&models.UserOAuthIdentity{});err!=nil{t.Fatal(err)}
	return NewUserOAuthIdentityRepository(db),db
}
func TestOAuthRefreshAndUnbindCannotRestoreOrRemoveMovedIdentity(t *testing.T){
	repo,db:=setupOAuthSnapshotTest(t)
	previous:=&models.User{Email:"telegram_123456@login.local",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	target:=&models.User{Email:"target@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	for _,u:=range []*models.User{previous,target}{if err:=db.Create(u).Error;err!=nil{t.Fatal(err)}}
	id:=&models.UserOAuthIdentity{UserID:previous.ID,Provider:"telegram",ProviderUserID:"123456",Username:"old"}
	if err:=repo.Create(id);err!=nil{t.Fatal(err)}
	stale:=*id
	next:=*id;next.UserID=target.ID;next.UpdatedAt=time.Now()
	if ok,err:=repo.MoveIfCurrent(id,&next,previous,target);err!=nil||!ok{t.Fatalf("move failed: %v",err)}
	refresh:=stale;refresh.Username="stale";refresh.UpdatedAt=time.Now()
	if ok,err:=repo.UpdateProfileIfCurrent(&stale,&refresh);err!=nil||ok{t.Fatal("stale metadata restored former ownership")}
	if ok,err:=repo.DeleteIfCurrent(&stale,previous);err!=nil||ok{t.Fatal("stale unbind removed current identity")}
	current,err:=repo.GetByProviderUserID("telegram","123456")
	if err!=nil||current==nil||current.UserID!=target.ID||current.Username!="old"{t.Fatal("new owner lost identity")}
	var retired models.User
	if err:=db.First(&retired,previous.ID).Error;err!=nil||retired.TokenVersion!=previous.TokenVersion+1{t.Fatal("former owner's credential version was not retired")}
}

func TestOAuthMoveRejectsFormerOwnerThatBoundRealEmail(t *testing.T){
	repo,db:=setupOAuthSnapshotTest(t)
	previous:=&models.User{Email:"telegram_987@login.local",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	target:=&models.User{Email:"target-move@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	for _,u:=range []*models.User{previous,target}{if err:=db.Create(u).Error;err!=nil{t.Fatal(err)}}
	id:=&models.UserOAuthIdentity{UserID:previous.ID,Provider:"telegram",ProviderUserID:"987"}
	if err:=repo.Create(id);err!=nil{t.Fatal(err)}
	if err:=db.Model(&models.User{}).Where("id = ?",previous.ID).Update("email","bound@example.invalid").Error;err!=nil{t.Fatal(err)}
	next:=*id;next.UserID=target.ID;next.UpdatedAt=time.Now()
	if ok,err:=repo.MoveIfCurrent(id,&next,previous,target);err!=nil||ok{t.Fatal("stale placeholder transfer accepted")}
	current,err:=repo.GetByProviderUserID("telegram","987")
	if err!=nil||current==nil||current.UserID!=previous.ID{t.Fatal("failed transfer did not roll back ownership")}
}

func TestOAuthUnbindRetiresCredentialVersionAndRemovesOnlyCurrentBinding(t *testing.T) {
	repo,db:=setupOAuthSnapshotTest(t)
	user:=&models.User{Email:"unbind@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
	identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:"telegram",ProviderUserID:"synthetic-unbind"}
	if err:=repo.Create(identity).Error;err!=nil{t.Fatal(err)}
	if ok,err:=repo.DeleteIfCurrent(identity,user);err!=nil||!ok{t.Fatal("current unbind failed")}
	current,err:=repo.GetByProviderUserID(identity.Provider,identity.ProviderUserID)
	if err!=nil||current!=nil{t.Fatal("identity not removed")}
	var currentUser models.User
	if err:=db.First(&currentUser,user.ID).Error;err!=nil||currentUser.TokenVersion!=user.TokenVersion+1{t.Fatal("unbind did not retire previous credentials")}
}
