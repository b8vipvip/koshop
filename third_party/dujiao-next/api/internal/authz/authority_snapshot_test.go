package authz

import (
	"fmt"
	"sync"
	"testing"
	"time"

	gormadapter "github.com/casbin/gorm-adapter/v3"
)

func TestRemoteInstancePolicyRevocationReflectedOnNextEnforce(t *testing.T) {
	first:=setupAuthzServiceTest(t)
	if err:=first.GrantRolePolicy("synthetic-remote","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
	if err:=first.SetAdminRoles(1,[]string{"synthetic-remote"});err!=nil{t.Fatal(err)}
	second,err:=NewService(first.db)
	if err!=nil{t.Fatal(err)}
	if allowed,err:=second.EnforceAdmin(1,"/admin/synthetic","GET");err!=nil||!allowed{t.Fatal("initial cached role not granted")}
	if err:=first.SetAdminRoles(1,nil);err!=nil{t.Fatal(err)}
	if allowed,err:=second.EnforceAdmin(1,"/admin/synthetic","GET");err!=nil||allowed{t.Fatal("remote instance retained revoked authorization")}
	if err:=first.SetAdminRoles(1,[]string{"synthetic-remote"});err!=nil{t.Fatal(err)}
	if allowed,err:=second.EnforceAdmin(1,"/admin/synthetic","GET");err!=nil||!allowed{t.Fatal("remote instance did not observe new committed policy")}
}

func TestAuthorityReadFailureNeverUsesCachedGrant(t *testing.T) {
	svc:=setupAuthzServiceTest(t)
	if err:=svc.GrantRolePolicy("synthetic-authority","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
	if err:=svc.SetAdminRoles(1,[]string{"synthetic-authority"});err!=nil{t.Fatal(err)}
	// Isolated synthetic fixture only: make the authority unavailable.
	if err:=svc.db.Exec("ALTER TABLE casbin_rule RENAME TO synthetic_unavailable_rule").Error;err!=nil{t.Fatal(err)}
	if allowed,err:=svc.EnforceAdmin(1,"/admin/synthetic","GET");err==nil||allowed{t.Fatal("authority failure granted cached policy")}
}

func TestAuthorityPolicySnapshotWithConcurrentReaders(t *testing.T) {
	svc:=setupAuthzServiceTest(t)
	if err:=svc.GrantRolePolicy("synthetic-reader","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
	if err:=svc.SetAdminRoles(1,[]string{"synthetic-reader"});err!=nil{t.Fatal(err)}
	var rows []gormadapter.CasbinRule
	for i:=0;i<200;i++{
		rows=append(rows,gormadapter.CasbinRule{Ptype:"p",V0:"role:synthetic-reader",V1:fmt.Sprintf("/admin/fixture/%d",i),V2:"GET"})
	}
	if err:=svc.db.Table(casbinTableName).Create(&rows).Error;err!=nil{t.Fatal(err)}
	if err:=svc.ReloadPolicy();err!=nil{t.Fatal(err)}
	started:=time.Now()
	var wg sync.WaitGroup
	for i:=0;i<16;i++{
		wg.Add(1)
		go func(){defer wg.Done()
			for j:=0;j<5;j++{
				allow,err:=svc.EnforceAdmin(1,"/admin/synthetic","GET")
				if err!=nil||!allow{t.Error("current committed policy denied")}
			}
		}()
	}
	wg.Wait()
	t.Logf("80 authoritative policy checks over 200 synthetic extra rules: %v",time.Since(started))
}
