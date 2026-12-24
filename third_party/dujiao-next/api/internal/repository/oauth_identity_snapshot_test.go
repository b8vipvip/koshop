package repository

import (
	"errors"
	"sync"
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
	if err:=repo.Create(identity);err!=nil{t.Fatal(err)}
	if ok,err:=repo.DeleteIfCurrent(identity,user);err!=nil||!ok{t.Fatal("current unbind failed")}
	current,err:=repo.GetByProviderUserID(identity.Provider,identity.ProviderUserID)
	if err!=nil||current!=nil{t.Fatal("identity not removed")}
	var currentUser models.User
	if err:=db.First(&currentUser,user.ID).Error;err!=nil||currentUser.TokenVersion!=user.TokenVersion+1{t.Fatal("unbind did not retire previous credentials")}
}

func TestOAuthCreateRejectsStaleAccountAndMultipleProviderBindings(t *testing.T) {
    repo,db:=setupOAuthSnapshotTest(t)
    user:=&models.User{Email:"create-oauth@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(&models.User{}).Where("id = ?",user.ID).Update("token_version",user.TokenVersion+1).Error;err!=nil{t.Fatal(err)}
    first:=&models.UserOAuthIdentity{UserID:user.ID,Provider:"telegram",ProviderUserID:"fixture-first"}
    if err:=repo.CreateForCurrentUser(first,user); !errors.Is(err,errOAuthSnapshotChanged) { t.Fatalf("stale creation result: %v",err) }
    if err:=db.First(user,user.ID).Error;err!=nil{t.Fatal(err)}
    if err:=repo.CreateForCurrentUser(first,user);err!=nil{t.Fatal(err)}
    second:=&models.UserOAuthIdentity{UserID:user.ID,Provider:"telegram",ProviderUserID:"fixture-second"}
    if err:=repo.CreateForCurrentUser(second,user); !errors.Is(err,ErrOAuthUserProviderConflict){t.Fatal("second binding accepted")}
    // Legacy duplicates are not silently resolved by picking an arbitrary row.
    if err:=repo.Create(second);err!=nil{t.Fatal(err)}
    if selected,err:=repo.GetByUserProvider(user.ID,"telegram");selected!=nil||!errors.Is(err,ErrOAuthUserProviderConflict){t.Fatal("ambiguous legacy mapping returned")}
}

func TestOAuthCreateConcurrentUserProviderSingleWinner(t *testing.T) {
    repo,db:=setupOAuthSnapshotTest(t)
    user:=&models.User{Email:"create-oauth-race@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    start:=make(chan struct{});results:=make(chan error,2)
    var ready sync.WaitGroup;ready.Add(2)
    for _,name:=range []string{"fixture-a","fixture-b"}{
        go func(name string){ready.Done();<-start;results<-repo.CreateForCurrentUser(&models.UserOAuthIdentity{UserID:user.ID,Provider:"telegram",ProviderUserID:name},user)}(name)
    }
    ready.Wait();close(start)
    winners:=0
    for i:=0;i<2;i++{if err:=<-results;err==nil{winners++}else if !errors.Is(err,ErrOAuthUserProviderConflict){t.Fatal(err)}}
    var count int64
    if err:=db.Model(&models.UserOAuthIdentity{}).Where("user_id = ?",user.ID).Count(&count).Error;err!=nil||count!=1||winners!=1{t.Fatalf("winners=%d rows=%d err=%v",winners,count,err)}
}
