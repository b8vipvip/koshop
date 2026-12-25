package service

import(
    "fmt"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAdminPaidStatusMemberAccountingAndCallbackAtomic(t *testing.T){
    for _,scenario:=range []string{"single","parent","child","parent-spend-failure","child-upgrade-failure","parent-outbox-failure"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t)
            levels:=fixtureMemberPaymentService(t,db)
            basic:=createMemberLevelFixture(t,db,"basic",0,"0",true)
            vip:=createMemberLevelFixture(t,db,"vip",1,"40",false)
            user:=createUserFixture(t,db,"admin-member@example.invalid",basic.ID)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            root:=createTestOrder(t,db,user.ID,"admin-member-root",decimal.NewFromInt(100))
            target:=root
            family:=[]*models.Order{root}
            if scenario!="single"{
                for i,amount:=range []int64{60,40}{
                    child:=createTestOrder(t,db,user.ID,fmt.Sprintf("admin-member-child-%d",i),decimal.NewFromInt(amount))
                    if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}
                    family=append(family,child)
                }
                if scenario=="child"||scenario=="child-upgrade-failure"{target=family[1]}
            }
            orders:=repository.NewOrderRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
            for _,o:=range family{
                ref:=models.DownstreamOrderRef{OrderID:o.ID,ApiCredentialID:1,DownstreamOrderNo:o.OrderNo,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
                if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            }
            svc:=&OrderService{orderRepo:orders,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db),memberLevelService:levels}
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,orders,nil,nil))
            failure:=scenario=="parent-spend-failure"||scenario=="child-upgrade-failure"||scenario=="parent-outbox-failure"
            if failure{
                trigger:="CREATE TRIGGER fail_admin_member BEFORE UPDATE OF total_spent ON users BEGIN SELECT RAISE(ABORT,'synthetic member failure'); END"
                if scenario=="child-upgrade-failure"{trigger="CREATE TRIGGER fail_admin_member BEFORE UPDATE OF member_level_id ON users BEGIN SELECT RAISE(ABORT,'synthetic upgrade failure'); END"}
                if scenario=="parent-outbox-failure"{trigger="CREATE TRIGGER fail_admin_member BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'synthetic callback failure'); END"}
                if err:=db.Exec(trigger).Error;err!=nil{t.Fatal(err)}
            }
            call:=func()error{_,err:=svc.UpdateOrderStatus(target.ID,constants.OrderStatusPaid);return err}
            err:=call()
            if failure{
                if err==nil{t.Fatal("failed admin member/outbox write reported success")}
                var current models.User
                if e:=db.First(&current,user.ID).Error;e!=nil{t.Fatal(e)}
                if !current.TotalSpent.Decimal.IsZero()||current.MemberLevelID!=basic.ID{t.Fatal("member accounting not rolled back")}
                for _,o:=range family{
                    var saved models.Order;if e:=db.First(&saved,o.ID).Error;e!=nil||saved.Status!=constants.OrderStatusPendingPayment{t.Fatal("family status not rolled back")}
                    ref,e:=refs.GetByOrderID(o.ID);if e!=nil||ref==nil||ref.CallbackRevision!=0{t.Fatal("callback not rolled back")}
                }
                if err:=db.Exec("DROP TRIGGER fail_admin_member").Error;err!=nil{t.Fatal(err)}
                err=call()
            }
            if err!=nil{t.Fatal(err)}
            if err:=call();err!=nil{t.Fatal(err)}
            var current models.User
            if err:=db.First(&current,user.ID).Error;err!=nil{t.Fatal(err)}
            want:=target.TotalAmount.StringFixed(2)
            if current.TotalSpent.StringFixed(2)!=want||current.MemberLevelID!=vip.ID{t.Fatalf("unexpected accumulated spend %s level %d want %s/%d",current.TotalSpent.String(),current.MemberLevelID,want,vip.ID)}
        })
    }
}
