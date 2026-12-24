package service

import (
    "errors"
    "sync"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

func setupTelegramRevisionTest(t *testing.T)(*SettingService,*SettingService,*gorm.DB){
    t.Helper()
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.Setting{});err!=nil{t.Fatal(err)}
    return NewSettingService(repository.NewSettingRepository(db)),NewSettingService(repository.NewSettingRepository(db)),db
}

func TestTelegramConfigConcurrentRevisionHasSingleWinner(t *testing.T){
    first,second,_:=setupTelegramRevisionTest(t)
    a,b:=TelegramBotConfigDefault(),TelegramBotConfigDefault()
    a.Basic.DisplayName="fixture A";b.Basic.DisplayName="fixture B"
    start:=make(chan struct{});results:=make(chan error,2);var ready sync.WaitGroup;ready.Add(2)
    for i,svc:=range []*SettingService{first,second}{
        cfg:=[]TelegramBotConfigSetting{a,b}[i]
        go func(svc *SettingService,cfg TelegramBotConfigSetting){ready.Done();<-start;_,err:=svc.UpdateTelegramBotConfig(cfg);results<-err}(svc,cfg)
    }
    ready.Wait();close(start)
    winners:=0
    for i:=0;i<2;i++{err:=<-results;if err==nil{winners++}else if !errors.Is(err,ErrTelegramBotConfigConflict){t.Fatal(err)}}
    cfg,err:=second.GetTelegramBotConfig()
    if err!=nil||cfg.ConfigVersion!=1||winners!=1{t.Fatalf("revision=%d winners=%d error=%v",cfg.ConfigVersion,winners,err)}
    if _,err:=first.UpdateTelegramBotConfig(a);!errors.Is(err,ErrTelegramBotConfigConflict){t.Fatal("stale whole form accepted")}
}

func TestTelegramHeartbeatNeverRegressesConfigurationOrStatus(t *testing.T){
    first,second,db:=setupTelegramRevisionTest(t)
    repo:=repository.NewSettingRepository(db)
    at:=time.Now().UTC().Truncate(time.Second)
    runtime:=TelegramBotRuntimeStatusSetting{LastSeenAt:at.Format(time.RFC3339Nano),BotVersion:"initial",ConfigVersion:0,LastConfigSyncAt:"preserved"}
    if _,err:=repo.Upsert(constants.SettingKeyTelegramBotRuntimeStatus,TelegramBotRuntimeStatusToMap(runtime));err!=nil{t.Fatal(err)}
    cfg,err:=first.UpdateTelegramBotConfig(TelegramBotConfigDefault());if err!=nil||cfg.ConfigVersion!=1{t.Fatal("configuration write failed")}
    newer:=TelegramBotRuntimeStatusSetting{LastSeenAt:at.Add(time.Second).Format(time.RFC3339Nano),BotVersion:"newer",ConfigVersion:-1,Connected:true}
    if version,err:=second.RecordTelegramBotHeartbeat(newer);err!=nil||version!=1{t.Fatal("heartbeat did not use config authority")}
    stale:=TelegramBotRuntimeStatusSetting{LastSeenAt:at.Format(time.RFC3339Nano),BotVersion:"old",ConfigVersion:-2}
    if version,err:=first.RecordTelegramBotHeartbeat(stale);err!=nil||version!=1{t.Fatal("stale heartbeat did not use config authority")}
    current,err:=first.GetTelegramBotRuntimeStatus()
    if err!=nil||current.ConfigVersion!=1||current.BotVersion!="newer"||current.LastConfigSyncAt!="preserved"||!current.Connected{t.Fatal("stale heartbeat replaced newer state")}
}
