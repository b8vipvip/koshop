package authz

import "testing"

func TestBuiltinRoleBootstrapRollsBackAllSeedsOnFailure(t *testing.T){
    svc:=setupAuthzServiceTest(t)
    if err:=svc.db.Exec("CREATE TRIGGER reject_builtin_policy BEFORE INSERT ON casbin_rule WHEN NEW.ptype = 'p' AND NEW.v0 = 'role:readonly_auditor' BEGIN SELECT RAISE(ABORT,'synthetic builtin failure'); END").Error;err!=nil{t.Fatal(err)}
    if err:=svc.BootstrapBuiltinRoles();err==nil{t.Fatal("expected seed failure")}
    var count int64
    if err:=svc.db.Table(casbinTableName).Count(&count).Error;err!=nil||count!=0{t.Fatal("failed bootstrap left partial roles")}
    if err:=svc.db.Exec("DROP TRIGGER reject_builtin_policy").Error;err!=nil{t.Fatal(err)}
    if err:=svc.BootstrapBuiltinRoles();err!=nil{t.Fatal(err)}
    if err:=svc.db.Table(casbinTableName).Count(&count).Error;err!=nil||count==0{t.Fatal("bootstrap did not commit")}
    before:=count
    if err:=svc.BootstrapBuiltinRoles();err!=nil{t.Fatal(err)}
    if err:=svc.db.Table(casbinTableName).Count(&count).Error;err!=nil||count!=before{t.Fatal("bootstrap created duplicate seeds")}
}
