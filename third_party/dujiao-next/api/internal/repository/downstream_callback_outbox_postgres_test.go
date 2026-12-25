package repository

import(
    "fmt"
    "strings"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/testsupport"
)
func TestCIPostgresCallbackEventAndLeaseSingleWinner(t *testing.T){
    db:=testsupport.OpenIsolatedPostgres(t,&models.DownstreamOrderRef{})
    repo:=NewDownstreamOrderRefRepository(db)
    row:=&models.DownstreamOrderRef{OrderID:1,ApiCredentialID:1,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
    if err:=repo.Create(row);err!=nil{t.Fatal(err)}
    now:=time.Now().UTC().Truncate(time.Microsecond)
    key:=strings.Repeat("a",64)
    staged:=raceCIPostgresAuthority(t,16,func(i int)ciAuthorityResult{
        current,err:=repo.StageCallbackEvent(row.ID,key,now)
        return ciAuthorityResult{current!=nil&&current.CallbackRevision==1,err}
    },nil)
    if staged!=16{t.Fatalf("duplicate stage not idempotent: %d",staged)}
    winners:=raceCIPostgresAuthority(t,16,func(i int)ciAuthorityResult{
        current,err:=repo.ClaimCallback(row.ID,1,fmt.Sprintf("lease-%d",i),now,now.Add(time.Minute))
        return ciAuthorityResult{current!=nil,err}
    },nil)
    current,err:=repo.GetByID(row.ID)
    if err!=nil||current==nil||winners!=1||current.CallbackRevision!=1||current.CallbackLeaseToken==""{t.Fatalf("lease winners=%d err=%v",winners,err)}
    if _,err:=repo.StageCallbackEvent(row.ID,strings.Repeat("b",64),now.Add(time.Second));err!=nil{t.Fatal(err)}
    done,err:=repo.FinishCallback(row.ID,1,current.CallbackLeaseToken,now.Add(2*time.Second),true,nil)
    if err!=nil||done.Applied||!done.Newer{t.Fatal("old lease completion overwrote next generation")}
    latest,err:=repo.GetByID(row.ID)
    if err!=nil||latest==nil||latest.CallbackRevision!=2||latest.CallbackStatus!=constants.CallbackStatusPending{t.Fatal("new callback event lost")}
    t.Log("16 concurrent duplicate stage requests retained revision 1; 16 claims produced exactly one lease; old completion preserved revision 2")
}
