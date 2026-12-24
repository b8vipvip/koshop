package service

import (
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/upstream"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

// Existing broadcast-only fixture implements the authority methods without
// introducing any actual network or credentials.
func (r *channelClientRepoStub) UpdateIfCurrent(before *models.ChannelClient,patch repository.ChannelClientPatch)(bool,error){return false,nil}
func (r *channelClientRepoStub) DeleteIfCurrent(before *models.ChannelClient)(bool,error){return false,nil}
func (r *channelClientRepoStub) RecordUseIfCurrent(before *models.ChannelClient,at time.Time)(bool,error){return false,nil}

func setupChannelClientAuthority(t *testing.T)(*ChannelClientService,*repository.GormChannelClientRepository,*gorm.DB){
    t.Helper()
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.ChannelClient{});err!=nil{t.Fatal(err)}
    repo:=repository.NewChannelClientRepository(db)
    return NewChannelClientService(repo,"synthetic-ci-app-secret"),repo,db
}
type channelUseRaceRepo struct{
    repository.ChannelClientRepository
    beforeUse func(*models.ChannelClient)
}
func (r *channelUseRaceRepo) RecordUseIfCurrent(before *models.ChannelClient,at time.Time)(bool,error){
    if r.beforeUse!=nil{r.beforeUse(before)}
    return r.ChannelClientRepository.RecordUseIfCurrent(before,at)
}

func TestChannelSignatureCannotRestoreRetiredCredential(t *testing.T){
    svc,repo,_:=setupChannelClientAuthority(t)
    created,err:=svc.CreateChannelClient("synthetic","telegram","","","");if err!=nil{t.Fatal(err)}
    now:=time.Now().Unix()
    method,path,body:="POST","/synthetic",[]byte("{}")
    sig:=upstream.Sign(created.ChannelSecret,method,path,now,body)
    if client,err:=svc.VerifyChannelSignature(created.ChannelKey,sig,now,method,path,body);err!=nil||client==nil{t.Fatal("initial synthetic verification failed")}
    svc.repo=&channelUseRaceRepo{ChannelClientRepository:repo,beforeUse:func(before *models.ChannelClient){
        retired:="synthetic-retired-ciphertext"
        disabled:=0
        if ok,err:=repo.UpdateIfCurrent(before,repository.ChannelClientPatch{Status:&disabled,ChannelSecret:&retired});err!=nil||!ok{t.Fatal("synthetic revocation failed")}
    }}
    if client,err:=svc.VerifyChannelSignature(created.ChannelKey,sig,now,method,path,body);client!=nil||!errors.Is(err,ErrChannelSignatureInvalid){t.Fatal("retired credential accepted")}
    current,err:=repo.FindByID(created.ID)
    if err!=nil||current==nil||current.Status!=0||current.ChannelSecret!="synthetic-retired-ciphertext"{t.Fatal("retired state was restored")}
}

func TestChannelTelemetryAndStalePatchNeverResurrectClient(t *testing.T){
    svc,repo,_:=setupChannelClientAuthority(t)
    created,err:=svc.CreateChannelClient("fixture","telegram","","","");if err!=nil{t.Fatal(err)}
    first,err:=repo.FindByID(created.ID);if err!=nil{t.Fatal(err)}
    now:=time.Now().UTC().Truncate(time.Second)
    for _,at:=range []time.Time{now,now.Add(-time.Minute)}{
        if ok,err:=repo.RecordUseIfCurrent(first,at);err!=nil||!ok{t.Fatal("current telemetry failed")}
    }
    current,err:=repo.FindByID(created.ID)
    if err!=nil||current.LastUsedAt==nil||!current.LastUsedAt.Equal(now)||!current.UpdatedAt.Equal(first.UpdatedAt){t.Fatal("telemetry regressed or changed edit generation")}
    rotated:="rotated-synthetic"
    if ok,err:=repo.UpdateIfCurrent(current,repository.ChannelClientPatch{ChannelSecret:&rotated});err!=nil||!ok{t.Fatal("rotation failed")}
    name:="stale"
    if ok,err:=repo.UpdateIfCurrent(first,repository.ChannelClientPatch{Name:&name});err!=nil||ok{t.Fatal("stale patch accepted")}
    current,err=repo.FindByID(created.ID);if err!=nil||current.ChannelSecret!=rotated||current.Name!="fixture"{t.Fatal("rotation was overwritten")}
    if ok,err:=repo.DeleteIfCurrent(current);err!=nil||!ok{t.Fatal("delete failed")}
    if ok,err:=repo.RecordUseIfCurrent(current,now.Add(time.Minute));err!=nil||ok{t.Fatal("deleted credential accepted")}
    if ok,err:=repo.UpdateIfCurrent(current,repository.ChannelClientPatch{Name:&name});err!=nil||ok{t.Fatal("deleted client resurrected")}
    if got,err:=repo.FindByID(created.ID);err!=nil||got!=nil{t.Fatal("deleted client reappeared")}
}
