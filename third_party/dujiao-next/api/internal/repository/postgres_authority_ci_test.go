package repository

import (
    "crypto/rand"
    "encoding/hex"
    "errors"
    "fmt"
    "net/url"
    "os"
    "sync"
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/constants"
    "gorm.io/driver/postgres"
    "gorm.io/gorm"
    "gorm.io/gorm/logger"
)

// Only the CI-only synthetic loopback database is accepted. Never pass a
// production DSN. A unique schema is created and only that schema is dropped.
func setupCIPostgresAuthority(t *testing.T, entities ...interface{}) *gorm.DB {
    t.Helper()
    raw := os.Getenv("KOSHOP_TEST_POSTGRES_DSN")
    if raw == "" { t.Skip("dedicated ephemeral PostgreSQL is not configured") }
    u, err := url.Parse(raw)
    if err != nil || u.Scheme != "postgres" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User == nil || u.User.Username() != "koshop_ci" || u.Path != "/koshop_ci_ephemeral" || u.RawQuery != "sslmode=disable" {
        t.Fatal("refusing non-CI PostgreSQL connection")
    }
    password, ok := u.User.Password()
    if !ok || password != "koshop_ci_synthetic_only" { t.Fatal("refusing non-CI PostgreSQL credentials") }
    conf := &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)}
    bootstrap, err := gorm.Open(postgres.Open(u.String()), conf)
    if err != nil { t.Fatal("ephemeral PostgreSQL connection failed") }
    pool, err := bootstrap.DB()
    if err != nil { t.Fatal("ephemeral pool unavailable") }
    t.Cleanup(func(){ _ = pool.Close() })
    var nonce [12]byte
    if _, err := rand.Read(nonce[:]); err != nil { t.Fatal(err) }
    schema := "koshop_ci_" + hex.EncodeToString(nonce[:])
    if err := bootstrap.Exec("CREATE SCHEMA "+schema).Error; err != nil { t.Fatal("isolated schema creation failed") }
    t.Cleanup(func(){ if err := bootstrap.Exec("DROP SCHEMA "+schema+" CASCADE").Error; err != nil { t.Error("isolated schema cleanup failed") } })
    q := u.Query()
    q.Set("search_path", schema)
    u.RawQuery = q.Encode()
    db, err := gorm.Open(postgres.Open(u.String()), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
    if err != nil { t.Fatal("isolated schema connection failed") }
    scoped, err := db.DB()
    if err != nil { t.Fatal(err) }
    scoped.SetMaxOpenConns(8)
    t.Cleanup(func(){ _ = scoped.Close() })
    var current string
    if err := db.Raw("SELECT current_schema()").Scan(&current).Error; err != nil || current != schema { t.Fatal("unexpected PostgreSQL schema") }
    if err := db.AutoMigrate(entities...); err != nil { t.Fatal(err) }
    return db
}

type ciAuthorityResult struct { ok bool; err error }

func raceCIPostgresAuthority(t *testing.T, count int, call func(int) ciAuthorityResult, expectedConflict error) int {
    t.Helper()
    start := make(chan struct{})
    results := make(chan ciAuthorityResult, count)
    var ready sync.WaitGroup
    ready.Add(count)
    for i:=0;i<count;i++ {
        go func(i int){ ready.Done(); <-start; results <- call(i) }(i)
    }
    ready.Wait(); close(start)
    winners:=0
    for i:=0;i<count;i++ {
        result:=<-results
        if result.err != nil {
            var sqlErr interface{ SQLState() string }
            if (expectedConflict != nil && errors.Is(result.err,expectedConflict)) || (errors.As(result.err,&sqlErr) && (sqlErr.SQLState()=="40001" || sqlErr.SQLState()=="40P01")) { continue }
            t.Errorf("unexpected database failure: %v",result.err)
        } else if result.ok { winners++ }
    }
    return winners
}

func TestCIPostgresReserveSendSingleWinner(t *testing.T) {
    db:=setupCIPostgresAuthority(t,&models.EmailVerifyCode{})
    repo:=NewEmailVerifyCodeRepository(db)
    now:=time.Now().UTC().Truncate(time.Microsecond)
    winners:=raceCIPostgresAuthority(t,8,func(i int) ciAuthorityResult {
        code:=&models.EmailVerifyCode{Email:"synthetic@example.invalid",Purpose:"reset",Code:fmt.Sprintf("fixture-%d",i),SentAt:now,CreatedAt:now,ExpiresAt:now.Add(time.Minute)}
        ok,err:=repo.ReserveSend(code,time.Minute)
        return ciAuthorityResult{ok,err}
    },nil)
    var rows int64
    if err:=db.Model(&models.EmailVerifyCode{}).Count(&rows).Error;err!=nil||winners!=1||rows!=1 { t.Fatalf("reservations winners=%d rows=%d err=%v",winners,rows,err) }
    t.Log("8 concurrent callers, one durable reservation; no delivery performed")
}

func TestCIPostgresMemberRankSingleWinner(t *testing.T) {
    db:=setupCIPostgresAuthority(t,&models.MemberLevel{})
    repo:=NewMemberLevelRepository(db)
    winners:=raceCIPostgresAuthority(t,8,func(i int) ciAuthorityResult {
        err:=repo.Create(&models.MemberLevel{Slug:fmt.Sprintf("ci-rank-%d",i),NameJSON:models.JSON{"en-US":"fixture"},SortOrder:7,IsActive:true})
        return ciAuthorityResult{err==nil,err}
    },ErrMemberLevelRankConflict)
    var rows int64
    if err:=db.Model(&models.MemberLevel{}).Where("is_active = ? AND sort_order = ?",true,7).Count(&rows).Error;err!=nil||winners!=1||rows!=1 { t.Fatalf("rank winners=%d rows=%d err=%v",winners,rows,err) }
    t.Log("8 concurrent callers, one active rank")
}

func TestCIPostgresAdminDeleteKeepsAccount(t *testing.T) {
    db:=setupCIPostgresAuthority(t,&models.Admin{})
    repo:=NewAdminRepository(db)
    a:=&models.Admin{Username:"ci-admin-a",PasswordHash:"synthetic"}
    b:=&models.Admin{Username:"ci-admin-b",PasswordHash:"synthetic"}
    if err:=repo.Create(a);err!=nil{t.Fatal(err)}
    if err:=repo.Create(b);err!=nil{t.Fatal(err)}
    users:=[]*models.Admin{a,b}
    winners:=raceCIPostgresAuthority(t,2,func(i int) ciAuthorityResult {
        target,operator:=users[i],users[1-i]
        ok,err:=repo.DeleteAuthzIfCurrent(operator.ID,target.ID,target.TokenVersion,target.Username,target.IsSuper)
        return ciAuthorityResult{ok,err}
    },ErrAdminDeleteLast)
    count,err:=repo.Count()
    if err!=nil||winners!=1||count!=1{t.Fatalf("delete winners=%d remaining=%d err=%v",winners,count,err)}
    t.Log("two concurrent deletion attempts, one account retained")
}

func TestCIPostgresOAuthMoveSingleBinding(t *testing.T){
    db:=setupCIPostgresAuthority(t,&models.User{},&models.UserOAuthIdentity{})
    repo:=NewUserOAuthIdentityRepository(db)
    owners:=[]*models.User{
        {Email:"telegram_80501@login.local",PasswordHash:"synthetic",Status:constants.UserStatusActive},
        {Email:"telegram_80502@login.local",PasswordHash:"synthetic",Status:constants.UserStatusActive},
    }
    target:=&models.User{Email:"synthetic-target@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    for _,u:=range append(append([]*models.User{},owners...),target){if err:=db.Create(u).Error;err!=nil{t.Fatal(err)}}
    identities:=[]*models.UserOAuthIdentity{
        {UserID:owners[0].ID,Provider:"telegram",ProviderUserID:"80501"},
        {UserID:owners[1].ID,Provider:"telegram",ProviderUserID:"80502"},
    }
    for _,id:=range identities{if err:=repo.Create(id);err!=nil{t.Fatal(err)}}
    winners:=raceCIPostgresAuthority(t,2,func(i int)ciAuthorityResult{
        previous:=identities[i]
        next:=*previous
        next.UserID=target.ID
        next.UpdatedAt=time.Now().UTC()
        ok,err:=repo.MoveIfCurrent(previous,&next,owners[i],target)
        return ciAuthorityResult{ok,err}
    },nil)
    var count int64
    if err:=db.Model(&models.UserOAuthIdentity{}).Where("user_id = ? AND provider = ?",target.ID,"telegram").Count(&count).Error;err!=nil||winners!=1||count!=1{t.Fatalf("transfers winners=%d target bindings=%d err=%v",winners,count,err)}
    for i,before:=range identities{
        current,err:=repo.GetByProviderUserID(before.Provider,before.ProviderUserID)
        if err!=nil||current==nil{t.Fatal("identity lost")}
        var owner models.User
        if err:=db.First(&owner,owners[i].ID).Error;err!=nil{t.Fatal(err)}
        if current.UserID==target.ID{
            if owner.TokenVersion!=owners[i].TokenVersion+1{t.Fatal("transferred former owner not retired")}
        }else if current.UserID!=owners[i].ID||owner.TokenVersion!=owners[i].TokenVersion{t.Fatal("losing transfer changed owner or credentials")}
    }
    t.Log("two concurrent ownership transfers, one target binding and only winning former owner retired")
}

func TestCIPostgresEmailVerifyClaimSingleWinner(t *testing.T){
    db:=setupCIPostgresAuthority(t,&models.EmailVerifyCode{})
    repo:=NewEmailVerifyCodeRepository(db)
    now:=time.Now().UTC().Truncate(time.Microsecond)
    row:=&models.EmailVerifyCode{Email:"synthetic-claim@example.invalid",Purpose:"reset",Code:"synthetic",SentAt:now,CreatedAt:now,ExpiresAt:now.Add(time.Minute)}
    if err:=repo.Create(row);err!=nil{t.Fatal(err)}
    winners:=raceCIPostgresAuthority(t,8,func(i int)ciAuthorityResult{
        ok,err:=repo.MarkVerified(row.ID,row.Email,row.Purpose,now,5)
        return ciAuthorityResult{ok,err}
    },nil)
    var persisted models.EmailVerifyCode
    if err:=db.First(&persisted,row.ID).Error;err!=nil||persisted.VerifiedAt==nil||winners!=1{t.Fatalf("verification winners=%d err=%v",winners,err)}
    t.Log("8 concurrent verification claims, one durable winner; no delivery or real OTP")
}
