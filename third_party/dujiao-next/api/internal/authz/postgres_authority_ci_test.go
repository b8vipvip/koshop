package authz

import (
    "fmt"
    "sort"
    "sync"
    "testing"
    "time"

    "github.com/dujiao-next/internal/testsupport"
    gormadapter "github.com/casbin/gorm-adapter/v3"
)

func TestCIPostgresPolicyRevocationAcrossInstances(t *testing.T){
    db:=testsupport.OpenIsolatedPostgres(t)
    first,err:=NewService(db)
    if err!=nil{t.Fatal(err)}
    // Ensure the adapter uses the generated schema rather than a shared table.
    var count int64
    if err:=db.Raw("SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name = ?",casbinTableName).Scan(&count).Error;err!=nil||count!=1{t.Fatal("policy table not scoped to generated schema")}
    if err:=first.GrantRolePolicy("synthetic-pg","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
    if err:=first.SetAdminRoles(1,[]string{"synthetic-pg"});err!=nil{t.Fatal(err)}
    second,err:=NewService(db);if err!=nil{t.Fatal(err)}
    if allowed,err:=second.EnforceAdmin(1,"/admin/synthetic","GET");err!=nil||!allowed{t.Fatal("initial permission not granted")}
    if err:=first.SetAdminRoles(1,nil);err!=nil{t.Fatal(err)}
    if allowed,err:=second.EnforceAdmin(1,"/admin/synthetic","GET");err!=nil||allowed{t.Fatal("obsolete grant survived cross-instance revoke")}
    if err:=first.SetAdminRoles(1,[]string{"synthetic-pg"});err!=nil{t.Fatal(err)}
    if allowed,err:=second.EnforceAdmin(1,"/admin/synthetic","GET");err!=nil||!allowed{t.Fatal("new grant not observed")}
    t.Log("real isolated PostgreSQL: grant, revoke, regrant observed across two independent Casbin services")
}

func TestCIPostgresPolicySnapshotConcurrentReaders(t *testing.T){
    db:=testsupport.OpenIsolatedPostgres(t)
    first,err:=NewService(db);if err!=nil{t.Fatal(err)}
    if err:=first.GrantRolePolicy("synthetic-pg-reader","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
    if err:=first.SetAdminRoles(1,[]string{"synthetic-pg-reader"});err!=nil{t.Fatal(err)}
    second,err:=NewService(db);if err!=nil{t.Fatal(err)}
    for _,size:=range []int{200,2000}{
        // Only synthetic rules in this test-owned random schema.
        if err:=db.Table(casbinTableName).Where("ptype = ? AND v0 = ? AND v1 <> ?","p","role:synthetic-pg-reader","/admin/synthetic").Delete(&gormadapter.CasbinRule{}).Error;err!=nil{t.Fatal(err)}
        rows:=make([]gormadapter.CasbinRule,size)
        for i:=range rows{rows[i]=gormadapter.CasbinRule{Ptype:"p",V0:"role:synthetic-pg-reader",V1:fmt.Sprintf("/admin/fixture/%d",i),V2:"GET"}}
        if err:=db.Table(casbinTableName).CreateInBatches(&rows,100).Error;err!=nil{t.Fatal(err)}
        for _,svc:=range []*Service{first,second}{if err:=svc.ReloadPolicy();err!=nil{t.Fatal(err)}}
        for _,concurrency:=range []int{8,16}{
            total:=concurrency*5
            durations:=make(chan time.Duration,total)
            start:=make(chan struct{})
            var ready,done sync.WaitGroup;ready.Add(concurrency);done.Add(concurrency)
            for i:=0;i<concurrency;i++{
                svc:=[]*Service{first,second}[i%2]
                go func(svc *Service){defer done.Done();ready.Done();<-start
                    for j:=0;j<5;j++{
                        begun:=time.Now()
                        allow,err:=svc.EnforceAdmin(1,"/admin/synthetic","GET")
                        durations<-time.Since(begun)
                        if err!=nil||!allow{t.Error("current durable permission denied")}
                    }
                }(svc)
            }
            ready.Wait();begin:=time.Now();close(start);done.Wait();elapsed:=time.Since(begin);close(durations)
            values:=make([]time.Duration,0,total)
            for d:=range durations{values=append(values,d)}
            if len(values)!=total{t.Fatal("missing timing samples")}
            sort.Slice(values,func(i,j int)bool{return values[i]<values[j]})
            percentile:=func(p int)time.Duration{idx:=(len(values)*p+99)/100-1;return values[idx]}
            t.Logf("synthetic PostgreSQL rules=%d concurrency=%d samples=%d wall=%v p50=%v p95=%v p99=%v",size,concurrency,total,elapsed,percentile(50),percentile(95),percentile(99))
        }
    }
}
