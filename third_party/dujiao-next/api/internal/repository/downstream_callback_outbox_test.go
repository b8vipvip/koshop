package repository

import(
    "strings"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

func TestCallbackOutboxGenerationFencesOldLeaseAndRetries(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{})
    if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)};pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
    repo:=NewDownstreamOrderRefRepository(db)
    legacy:=&models.DownstreamOrderRef{OrderID:1,ApiCredentialID:1,CallbackURL:"https://example.invalid/legacy",CallbackStatus:constants.CallbackStatusPending}
    row:=&models.DownstreamOrderRef{OrderID:2,ApiCredentialID:1,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
    for _,r:=range []*models.DownstreamOrderRef{legacy,row}{if err:=repo.Create(r);err!=nil{t.Fatal(err)}}
    now:=time.Now().UTC().Truncate(time.Second)
    if due,err:=repo.ListDueCallbacks(now,10);err!=nil||len(due)!=0{t.Fatal("legacy pending rows automatically reactivated")}
    aKey,bKey:=strings.Repeat("a",64),strings.Repeat("b",64)
    a,err:=repo.StageCallbackEvent(row.ID,aKey,now);if err!=nil||a==nil||a.CallbackRevision!=1{t.Fatal("first staging failed")}
    dup,err:=repo.StageCallbackEvent(row.ID,aKey,now.Add(time.Second));if err!=nil||dup==nil||dup.CallbackRevision!=1{t.Fatal("same event duplicated")}
    lease,err:=repo.ClaimCallback(row.ID,1,"lease-a",now,now.Add(time.Minute));if err!=nil||lease==nil{t.Fatal("first lease failed")}
    if other,err:=repo.ClaimCallback(row.ID,1,"duplicate",now,now.Add(time.Minute));err!=nil||other!=nil{t.Fatal("duplicate lease accepted")}
    b,err:=repo.StageCallbackEvent(row.ID,bKey,now.Add(time.Second));if err!=nil||b==nil||b.CallbackRevision!=2||b.CallbackLeaseToken!="lease-a"{t.Fatal("new event lost prior lease")}
    if newer,err:=repo.ClaimCallback(row.ID,2,"lease-b-too-early",now.Add(time.Second),now.Add(time.Minute));err!=nil||newer!=nil{t.Fatal("new revision overlapped old lease")}
    result,err:=repo.FinishCallback(row.ID,1,"lease-a",now.Add(2*time.Second),true,nil)
    if err!=nil||result.Applied||!result.Newer{t.Fatal("old success marked new event sent")}
    current,err:=repo.GetByID(row.ID);if err!=nil||current==nil||current.CallbackRevision!=2||current.CallbackStatus!=constants.CallbackStatusPending||current.CallbackLeaseToken!=""{t.Fatal("new event not pending after old completion")}
    if due,err:=repo.ListDueCallbacks(now.Add(2*time.Second),10);err!=nil||len(due)!=1||due[0].ID!=row.ID{t.Fatal("new staged event not recoverable")}
    lease,err=repo.ClaimCallback(row.ID,2,"lease-b",now.Add(2*time.Second),now.Add(3*time.Second));if err!=nil||lease==nil{t.Fatal("new claim failed")}
    lease,err=repo.ClaimCallback(row.ID,2,"lease-b-recovered",now.Add(4*time.Second),now.Add(time.Minute));if err!=nil||lease==nil{t.Fatal("expired lease not recovered")}
    if result,err:=repo.FinishCallback(row.ID,2,"lease-b",now.Add(5*time.Second),true,nil);err!=nil||result.Applied||result.Newer{t.Fatal("expired worker completed replacement lease")}
    retryAt:=now.Add(30*time.Second)
    if result,err:=repo.FinishCallback(row.ID,2,"lease-b-recovered",now.Add(5*time.Second),false,&retryAt);err!=nil||!result.Applied{t.Fatal("current retry not persisted")}
    if due,err:=repo.ListDueCallbacks(now.Add(29*time.Second),10);err!=nil||len(due)!=0{t.Fatal("retry visible too early")}
    if due,err:=repo.ListDueCallbacks(retryAt,10);err!=nil||len(due)!=1{t.Fatal("due retry not visible")}
    lease,err=repo.ClaimCallback(row.ID,2,"lease-b-final",retryAt,retryAt.Add(time.Minute));if err!=nil||lease==nil{t.Fatal("retry lease failed")}
    if result,err:=repo.FinishCallback(row.ID,2,"lease-b-final",retryAt.Add(time.Second),true,nil);err!=nil||!result.Applied{t.Fatal("current delivery not recorded")}
    if dup,err:=repo.StageCallbackEvent(row.ID,bKey,retryAt.Add(time.Minute));err!=nil||dup==nil||dup.CallbackStatus!=constants.CallbackStatusSent||dup.CallbackRevision!=2{t.Fatal("duplicate sent event restaged")}
}
