package authz

import (
	"testing"
)

func TestAdminRoleReplacementRollsBackOnPolicyInsertFailure(t *testing.T) {
	svc:=setupAuthzServiceTest(t)
	if err:=svc.GrantRolePolicy("synthetic-existing","/admin/synthetic-existing","GET");err!=nil{t.Fatal(err)}
	if err:=svc.SetAdminRoles(1,[]string{"synthetic-existing"});err!=nil{t.Fatal(err)}
	if err:=svc.db.Exec("CREATE TRIGGER reject_role_link BEFORE INSERT ON casbin_rule WHEN NEW.ptype = 'g' AND NEW.v0 = 'admin:1' AND NEW.v1 = 'role:synthetic-rejected' BEGIN SELECT RAISE(ABORT, 'synthetic link failure'); END").Error;err!=nil{t.Fatal(err)}
	if err:=svc.SetAdminRoles(1,[]string{"synthetic-first","synthetic-rejected"});err==nil{t.Fatal("expected transaction failure")}
	roles,err:=svc.GetAdminRoles(1)
	if err!=nil||len(roles)!=1||roles[0]!="role:synthetic-existing"{t.Fatalf("failed transaction changed existing policy: %v %v",roles,err)}
	allow,err:=svc.EnforceAdmin(1,"/admin/synthetic-existing","GET")
	if err!=nil||!allow{t.Fatal("failed update revoked prior valid membership")}
	var count int64
	if err:=svc.db.Table(casbinTableName).Where("ptype = ? AND (v0 = ? OR v0 = ?)", "g","role:synthetic-first","role:synthetic-rejected").Count(&count).Error;err!=nil||count!=0{t.Fatal("failed transaction persisted newly provisioned role anchors")}
}

func TestUnhealthyPolicyDeniesUntilReload(t *testing.T) {
	svc:=setupAuthzServiceTest(t)
	if err:=svc.GrantRolePolicy("synthetic-role","/admin/synthetic","GET");err!=nil{t.Fatal(err)}
	if err:=svc.SetAdminRoles(1,[]string{"synthetic-role"});err!=nil{t.Fatal(err)}
	svc.policyMu.Lock()
	svc.policyHealthy=false
	svc.policyMu.Unlock()
	if allowed,err:=svc.EnforceAdmin(1,"/admin/synthetic","GET");allowed||err==nil{t.Fatal("unhealthy policy was allowed")}
	if err:=svc.ReloadPolicy();err!=nil{t.Fatal(err)}
	if allowed,err:=svc.EnforceAdmin(1,"/admin/synthetic","GET");!allowed||err!=nil{t.Fatal("successful reload did not recover policy")}
}
