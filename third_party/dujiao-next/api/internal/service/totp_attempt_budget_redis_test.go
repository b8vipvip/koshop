package service

import (
    "context"
    "fmt"
    "os"
    "sync"
    "testing"
    "time"

    "github.com/redis/go-redis/v9"
)
func TestTOTPEnrollmentAttemptBudgetRedis(t *testing.T){
    addr:=os.Getenv("KOSHOP_TEST_REDIS_ADDR")
    if addr==""{t.Skip("isolated Redis not configured")}
    client:=redis.NewClient(&redis.Options{Addr:addr})
    t.Cleanup(func(){_ = client.Close()})
    fixture:=totpEnableSubject{tokenVersion:9,pendingSecret:fmt.Sprintf("synthetic-%d",time.Now().UnixNano())}
    key:=enrollmentAttemptKey("user",987,fixture)
    replacement:=fixture;replacement.pendingSecret+="replacement"
    nextKey:=enrollmentAttemptKey("user",987,replacement)
    if key==nextKey{t.Fatal("generation budget not isolated")}
    t.Cleanup(func(){ _=client.Del(context.Background(),key,nextKey).Err() })
    start:=make(chan struct{});var ready sync.WaitGroup;ready.Add(16)
    results:=make(chan bool,16);errs:=make(chan error,16)
    for i:=0;i<16;i++{go func(){ready.Done();<-start;ok,err:=reserveEnrollmentAttempt(client,key,5,time.Minute);results<-ok;errs<-err}()}
    ready.Wait();close(start)
    allowed:=0
    for i:=0;i<16;i++{if err:=<-errs;err!=nil{t.Fatal(err)};if <-results{allowed++}}
    if allowed!=5{t.Fatalf("attempts allowed=%d want=5",allowed)}
    if ttl,err:=client.PTTL(context.Background(),key).Result();err!=nil||ttl<=0{t.Fatal("counter lacks bounded TTL")}
    if ok,err:=reserveEnrollmentAttempt(client,nextKey,5,time.Minute);err!=nil||!ok{t.Fatal("replacement inherited old budget")}
}
