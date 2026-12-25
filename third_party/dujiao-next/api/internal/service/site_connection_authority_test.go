package service

import(
    "errors"
    "net/http"
    "net/http/httptest"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

func setupSiteConnectionAuthority(t *testing.T)(*SiteConnectionService,*repository.GormSiteConnectionRepository){
    t.Helper()
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.SiteConnection{});err!=nil{t.Fatal(err)}
    repo:=repository.NewSiteConnectionRepository(db)
    return NewSiteConnectionService(repo,"synthetic-key",t.TempDir()),repo
}

func TestDelayedSitePingCannotReviveRetiredConnection(t *testing.T){
    svc,repo:=setupSiteConnectionAuthority(t)
    entered,release:=make(chan struct{}),make(chan struct{})
    origin:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        close(entered);<-release;_,_=w.Write([]byte(`{"ok":true,"site_name":"synthetic"}`))
    }))
    defer origin.Close()
    conn,err:=svc.Create(CreateConnectionInput{Name:"synthetic",BaseURL:origin.URL,ApiKey:"fixture",ApiSecret:"fixture-secret"})
    if err!=nil{t.Fatal(err)}
    done:=make(chan error,1)
    go func(){_,err:=svc.Ping(conn.ID);done<-err}()
    select{case <-entered:case <-time.After(3*time.Second):close(release);t.Fatal("synthetic ping did not reach fixture")}
    err=svc.SetStatus(conn.ID,constants.ConnectionStatusDisabled)
    close(release)
    if err!=nil{t.Fatal(err)}
    if err:=<-done;!errors.Is(err,ErrConnectionChanged){t.Fatalf("stale ping result: %v",err)}
    saved,err:=repo.GetByID(conn.ID)
    if err!=nil||saved==nil||saved.Status!=constants.ConnectionStatusDisabled||saved.LastPingOK{t.Fatal("retired connection revived")}
}

func TestSiteConnectionPingOrderingAndCredentialEditInvalidateOldReceipt(t *testing.T){
    svc,repo:=setupSiteConnectionAuthority(t)
    conn,err:=svc.Create(CreateConnectionInput{Name:"synthetic",BaseURL:"https://fixture.example.invalid",ApiKey:"fixture",ApiSecret:"fixture-secret"})
    if err!=nil{t.Fatal(err)}
    snapshot,err:=repo.GetByID(conn.ID);if err!=nil{t.Fatal(err)}
    now:=time.Now().UTC().Truncate(time.Second)
    if ok,err:=repo.RecordPingIfCurrent(snapshot,now,true);err!=nil||!ok{t.Fatal("current fixture ping failed")}
    current,err:=repo.GetByID(conn.ID);if err!=nil{t.Fatal(err)}
    if ok,err:=repo.RecordPingIfCurrent(current,now.Add(-time.Second),false);err!=nil||ok{t.Fatal("older receipt accepted")}
    updated,err:=svc.Update(conn.ID,UpdateConnectionInput{ApiSecret:"replacement"})
    if err!=nil||updated==nil||updated.Status!=constants.ConnectionStatusPending||updated.LastPingAt!=nil||updated.LastPingOK{t.Fatal("old endpoint verification restored after rotation")}
    if ok,err:=repo.RecordPingIfCurrent(current,now.Add(time.Second),true);err!=nil||ok{t.Fatal("old credential verified replacement")}
}
