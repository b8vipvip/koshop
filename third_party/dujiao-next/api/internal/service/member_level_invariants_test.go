package service

import (
	"errors"
	"path/filepath"
	"sync"
	"testing"

	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/glebarez/sqlite"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

func TestInactiveMemberLevelCreationRespectsExplicitFlag(t *testing.T) {
	svc, _ := newMemberLevelServiceForTest(t)
	level := &models.MemberLevel{NameJSON: models.JSON{"zh-CN":"synthetic"}, Slug:"inactive-explicit", SortOrder: 3, IsActive:false, DiscountRate:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
	if err:=svc.CreateLevel(level); err!=nil { t.Fatal(err) }
	current, err:=svc.GetByID(level.ID)
	if err!=nil || current==nil || current.IsActive || level.IsActive { t.Fatal("explicitly inactive level became active") }
	level.IsDefault=true
	if err:=svc.UpdateLevel(level); !errors.Is(err,ErrMemberLevelInactiveDefault) { t.Fatal("inactive default should be rejected") }
}

func TestRepositoryCannotDeleteCurrentDefaultAfterStaleRead(t *testing.T) {
	svc,db:=newMemberLevelServiceForTest(t)
	old:=createMemberLevelFixture(t,db,"default-delete-protected-old",0,"0",true)
	target:=createMemberLevelFixture(t,db,"default-delete-protected-target",1,"1",false)
	target.IsDefault=true
	if err:=svc.UpdateLevel(&target);err!=nil{t.Fatal(err)}
	if err:=svc.levelRepo.Delete(target.ID); !errors.Is(err,repository.ErrMemberLevelProtectedDefault){t.Fatal("repository deleted current default")}
	current,err:=svc.levelRepo.GetDefault()
	if err!=nil||current==nil||current.ID!=target.ID||current.ID==old.ID{t.Fatal("default was removed")}
}

func TestConcurrentMemberLevelRankReservation(t *testing.T) {
	path:=filepath.Join(t.TempDir(),"levels.sqlite")+"?_pragma=busy_timeout(1000)&_pragma=journal_mode(WAL)"
	db,err:=gorm.Open(sqlite.Open(path),&gorm.Config{})
	if err!=nil{t.Fatal(err)}
	pool,err:=db.DB();if err!=nil{t.Fatal(err)}
	pool.SetMaxOpenConns(4)
	t.Cleanup(func(){_ = pool.Close()})
	if err:=db.AutoMigrate(&models.MemberLevel{});err!=nil{t.Fatal(err)}
	repo:=repository.NewMemberLevelRepository(db)
	start:=make(chan struct{})
	var ready sync.WaitGroup
	ready.Add(2)
	results:=make(chan error,2)
	for _,slug:=range []string{"rank-race-a","rank-race-b"}{
		go func(slug string){
			ready.Done()
			<-start
			results<-repo.Create(&models.MemberLevel{NameJSON:models.JSON{"zh-CN":slug},Slug:slug,IsActive:true,SortOrder:9,DiscountRate:models.NewMoneyFromDecimal(decimal.NewFromInt(100))})
		}(slug)
	}
	ready.Wait()
	close(start)
	success:=0
	for i:=0;i<2;i++{if <-results==nil{success++}}
	var count int64
	if err:=db.Model(&models.MemberLevel{}).Where("sort_order = ? AND is_active = ?",9,true).Count(&count).Error;err!=nil{t.Fatal(err)}
	if success!=1 || count!=1{t.Fatalf("concurrent identical rank: successful=%d rows=%d",success,count)}
}
