package authz

import (
	"sync"
	"testing"
)

func TestInvalidRoleReplacementRetainsExistingMembership(t *testing.T) {
	svc:=setupAuthzServiceTest(t)
	if err:=svc.GrantRolePolicy("synthetic-original","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
	if err:=svc.SetAdminRoles(1,[]string{"synthetic-original"});err!=nil{t.Fatal(err)}
	for _,roles:=range [][]string{{"synthetic-other",""},{"synthetic-other",roleAnchor}}{
		if err:=svc.SetAdminRoles(1,roles);err==nil{t.Fatal("invalid role replacement accepted")}
		current,err:=svc.GetAdminRoles(1)
		if err!=nil||len(current)!=1||current[0]!="role:synthetic-original"{t.Fatal("invalid input removed existing membership")}
		allow,err:=svc.EnforceAdmin(1,"/admin/synthetic","GET")
		if err!=nil||!allow{t.Fatal("invalid input revoked unrelated existing policy")}
	}
}

func TestConcurrentRoleReplacementDoesNotUnionAssignments(t *testing.T) {
	svc:=setupAuthzServiceTest(t)
	for _,role:=range []string{"synthetic-left","synthetic-right"}{
		if _,err:=svc.EnsureRole(role);err!=nil{t.Fatal(err)}
	}
	for i:=0;i<12;i++{
		start:=make(chan struct{})
		results:=make(chan error,2)
		var ready sync.WaitGroup
		ready.Add(2)
		for _,role:=range []string{"synthetic-left","synthetic-right"}{
			go func(role string){
				ready.Done();<-start
				results<-svc.SetAdminRoles(1,[]string{role,role})
			}(role)
		}
		ready.Wait();close(start)
		for j:=0;j<2;j++{if err:=<-results;err!=nil{t.Fatal(err)}}
		current,err:=svc.GetAdminRoles(1)
		if err!=nil||len(current)!=1||(current[0]!="role:synthetic-left"&&current[0]!="role:synthetic-right"){t.Fatal("concurrent replacement produced mixed roles")}
	}
}
