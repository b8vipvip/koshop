package repository

import (
    "bytes"
    "log"
    "strings"
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
    "gorm.io/gorm/logger"
)

func TestChannelClientCredentialValuesDoNotReachSQLTrace(t *testing.T){
    var trace bytes.Buffer
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{Logger:logger.New(log.New(&trace,"",0),logger.Config{LogLevel:logger.Info})})
    if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)};pool.SetMaxOpenConns(1);t.Cleanup(func(){_=pool.Close()})
    if err:=db.AutoMigrate(&models.ChannelClient{});err!=nil{t.Fatal(err)}
    trace.Reset()
    repo:=NewChannelClientRepository(db)
    code:="fixture-sensitive-channel-key"
    cipher:="fixture-sensitive-channel-cipher"
    bot:="fixture-sensitive-channel-bot"
    client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:code,ChannelSecret:cipher,BotToken:bot,Status:1}
    if err:=repo.Create(client);err!=nil{t.Fatal(err)}
    stored,err:=repo.FindByChannelKey(code);if err!=nil||stored==nil{t.Fatal(err)}
    if _,err:=repo.FindByID(client.ID);err!=nil{t.Fatal(err)}
    if _,err:=repo.FindActiveByChannelType("telegram");err!=nil{t.Fatal(err)}
    if _,err:=repo.FindAll();err!=nil{t.Fatal(err)}
    if current,err:=repo.RecordUseIfCurrent(stored,time.Now());err!=nil||!current{t.Fatal("current credential rejected")}
    newCipher:="fixture-sensitive-new-cipher"
    if current,err:=repo.UpdateIfCurrent(stored,ChannelClientPatch{ChannelSecret:&newCipher});err!=nil||!current{t.Fatal("credential rotation failed")}
    if current,err:=repo.RecordUseIfCurrent(stored,time.Now());err!=nil||current{t.Fatal("stale credential authorized")}
    latest,err:=repo.FindByID(client.ID);if err!=nil||latest==nil{t.Fatal(err)}
    if current,err:=repo.DeleteIfCurrent(latest);err!=nil||!current{t.Fatal("credential deletion failed")}
    for _,secret:=range []string{code,cipher,bot,newCipher}{
        if strings.Contains(trace.String(),secret){t.Fatal("credential material reached SQL trace")}
    }
    // A separate ordinary query still uses the caller's logger.
    if err:=db.Exec("SELECT 12345").Error;err!=nil{t.Fatal(err)}
    if !strings.Contains(trace.String(),"12345"){t.Fatal("credential boundary disabled global diagnostics")}
}
