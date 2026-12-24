package authz

import "testing"

func TestRoleDeleteRollsBackPolicyAndMembershipTogether(t *testing.T){
    first:=setupAuthzServiceTest(t)
    if err:=first.GrantRolePolicy("synthetic-delete","/admin/synthetic-delete","GET");err!=nil{t.Fatal(err)}
    if err:=first.SetAdminRoles(1,[]string{"synthetic-delete"});err!=nil{t.Fatal(err)}
    second,err:=NewService(first.db);if err!=nil{t.Fatal(err)}
    if err:=first.db.Exec("CREATE TRIGGER reject_role_delete BEFORE DELETE ON casbin_rule WHEN OLD.ptype='g' AND OLD.v1='role:synthetic-delete' BEGIN SELECT RAISE(ABORT,'synthetic delete failure'); END").Error;err!=nil{t.Fatal(err)}
    if err:=first.DeleteRole("synthetic-delete");err==nil{t.Fatal("expected grouped delete failure")}
    for _,svc:=range []*Service{first,second}{
        if allow,err:=svc.EnforceAdmin(1,"/admin/synthetic-delete","GET");err!=nil||!allow{t.Fatal("failed role deletion partially removed permission")}
    }
    if err:=first.db.Exec("DROP TRIGGER reject_role_delete").Error;err!=nil{t.Fatal(err)}
    if err:=first.DeleteRole("synthetic-delete");err!=nil{t.Fatal(err)}
    if allow,err:=second.EnforceAdmin(1,"/admin/synthetic-delete","GET");err!=nil||allow{t.Fatal("successful role deletion did not retire remote permission")}
}

func TestRoleGrantRollsBackNewAnchorOnPolicyInsertFailure(t *testing.T){
    svc:=setupAuthzServiceTest(t)
    if err:=svc.db.Exec("CREATE TRIGGER reject_new_policy BEFORE INSERT ON casbin_rule WHEN NEW.ptype='p' AND NEW.v0='role:synthetic-failure' BEGIN SELECT RAISE(ABORT,'synthetic role policy failure'); END").Error;err!=nil{t.Fatal(err)}
    if err:=svc.GrantRolePolicy("synthetic-failure","/admin/synthetic-failure","GET");err==nil{t.Fatal("expected grant insert failure")}
    var count int64
    if err:=svc.db.Table(casbinTableName).Where("v0 = ?","role:synthetic-failure").Count(&count).Error;err!=nil||count!=0{t.Fatal("failed grant persisted role anchor")}
}
