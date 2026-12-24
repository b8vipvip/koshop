package repository

import (
	"errors"
	"path/filepath"
	"sync"
	"testing"

	"github.com/dujiao-next/internal/models"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestAdminDeleteRejectsProtectedOrStaleTarget(t *testing.T) {
	repo,db:=setupAdminPatchTest(t)
	operator:=&models.Admin{Username:"synthetic-operator",PasswordHash:"synthetic"}
	target:=&models.Admin{Username:"synthetic-target",PasswordHash:"synthetic"}
	if err:=repo.Create(operator);err!=nil{t.Fatal(err)}
	if err:=repo.Create(target);err!=nil{t.Fatal(err)}
	if err:=db.Model(&models.Admin{}).Where("id = ?",target.ID).Updates(map[string]interface{}{"username":ProtectedAdminUsername,"is_super":true}).Error;err!=nil{t.Fatal(err)}
	if ok,err:=repo.DeleteAuthzIfCurrent(operator.ID,target.ID,target.TokenVersion,target.Username,target.IsSuper);err!=nil||ok{t.Fatal("stale request removed updated protected identity")}
	if ok,err:=repo.DeleteAuthzIfCurrent(operator.ID,target.ID,target.TokenVersion,ProtectedAdminUsername,true);ok||!errors.Is(err,ErrAdminIdentityProtected){t.Fatal("protected delete accepted")}
	current,err:=repo.GetByID(target.ID)
	if err!=nil||current==nil||current.Username!=ProtectedAdminUsername||!current.IsSuper{t.Fatal("protected identity was removed")}
}

func TestConcurrentAdminDeleteKeepsAtLeastOneAccount(t *testing.T) {
	path:=filepath.Join(t.TempDir(),"admins.sqlite")+"?_pragma=busy_timeout(1000)&_pragma=journal_mode(WAL)"
	db,err:=gorm.Open(sqlite.Open(path),&gorm.Config{});if err!=nil{t.Fatal(err)}
	pool,err:=db.DB();if err!=nil{t.Fatal(err)}
	pool.SetMaxOpenConns(4)
	t.Cleanup(func(){_ = pool.Close()})
	if err:=db.AutoMigrate(&models.Admin{});err!=nil{t.Fatal(err)}
	repo:=NewAdminRepository(db)
	a:=&models.Admin{Username:"synthetic-delete-a",PasswordHash:"synthetic"}
	b:=&models.Admin{Username:"synthetic-delete-b",PasswordHash:"synthetic"}
	if err:=repo.Create(a);err!=nil{t.Fatal(err)}
	if err:=repo.Create(b);err!=nil{t.Fatal(err)}
	start:=make(chan struct{})
	results:=make(chan bool,2)
	var ready sync.WaitGroup
	ready.Add(2)
	for _,target:=range []*models.Admin{a,b}{
		go func(target *models.Admin){
			operator:=a.ID
			if target.ID==a.ID{operator=b.ID}
			ready.Done();<-start
			ok,err:=repo.DeleteAuthzIfCurrent(operator,target.ID,target.TokenVersion,target.Username,target.IsSuper)
			results<-err==nil&&ok
		}(target)
	}
	ready.Wait();close(start)
	success:=0
	for i:=0;i<2;i++{if <-results{success++}}
	count,err:=repo.Count()
	if err!=nil||success>1||count<1||count!=int64(2-success){t.Fatalf("concurrent delete success=%d remaining=%d err=%v",success,count,err)}
}
