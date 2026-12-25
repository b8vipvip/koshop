package service
import (
    "fmt"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)
func fixtureMemberPaymentService(t *testing.T,db *gorm.DB)*MemberLevelService{
    t.Helper()
    if err:=db.AutoMigrate(&models.MemberLevel{});err!=nil{t.Fatal(err)}
    return NewMemberLevelService(repository.NewMemberLevelRepository(db),nil,repository.NewUserRepository(db))
}
func TestMemberWalletPaymentAccountingAndUpgradeAtomic(t *testing.T){
    for _,failure:=range []string{"none","spent-write","upgrade-write"}{
        t.Run(failure,func(t *testing.T){
            svc,db:=setupPaymentServiceWalletTest(t)
            levels:=fixtureMemberPaymentService(t,db);svc.SetMemberLevelService(levels)
            basic:=createMemberLevelFixture(t,db,"basic",0,"0",true)
            vip:=createMemberLevelFixture(t,db,"vip",1,"40",false)
            user:=createUserFixture(t,db,"wallet-member@example.invalid",basic.ID)
            order:=createTestOrder(t,db,user.ID,"member-wallet",decimal.NewFromInt(50))
            account:=models.WalletAccount{UserID:user.ID,Balance:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
            if err:=db.Create(&account).Error;err!=nil{t.Fatal(err)}
            if failure!="none"{
                column:="total_spent";if failure=="upgrade-write"{column="member_level_id"}
                if err:=db.Exec(fmt.Sprintf("CREATE TRIGGER fail_member_payment BEFORE UPDATE OF %s ON users BEGIN SELECT RAISE(ABORT,'synthetic member write failure'); END",column)).Error;err!=nil{t.Fatal(err)}
            }
            call:=func()error{_,err:=svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,ChannelID:0,UseBalance:true});return err}
            read:=func()(models.Order,models.User,models.WalletAccount,int64,int64){
                t.Helper();var o models.Order;var u models.User;var a models.WalletAccount;var pay,ledger int64
                if err:=db.First(&o,order.ID).Error;err!=nil{t.Fatal(err)}
                if err:=db.First(&u,user.ID).Error;err!=nil{t.Fatal(err)}
                if err:=db.First(&a,account.ID).Error;err!=nil{t.Fatal(err)}
                if err:=db.Model(&models.Payment{}).Where("order_id=?",order.ID).Count(&pay).Error;err!=nil{t.Fatal(err)}
                if err:=db.Model(&models.WalletTransaction{}).Where("user_id=?",user.ID).Count(&ledger).Error;err!=nil{t.Fatal(err)}
                return o,u,a,pay,ledger
            }
            err:=call()
            if failure!="none"{
                o,u,a,pay,ledger:=read()
                if err==nil||o.Status!=constants.OrderStatusPendingPayment||pay!=0||ledger!=0||u.MemberLevelID!=basic.ID||!u.TotalSpent.Decimal.IsZero()||a.Balance.StringFixed(2)!="100.00"{t.Fatalf("failed member write committed payment: err=%v status=%s spend=%s wallet=%s pay=%d ledger=%d",err,o.Status,u.TotalSpent.String(),a.Balance.String(),pay,ledger)}
                if err:=db.Exec("DROP TRIGGER fail_member_payment").Error;err!=nil{t.Fatal(err)}
                err=call()
            }
            if err!=nil{t.Fatal(err)}
            o,u,a,pay,ledger:=read();if o.Status!=constants.OrderStatusPaid||u.MemberLevelID!=vip.ID||u.TotalSpent.StringFixed(2)!="50.00"||a.Balance.StringFixed(2)!="50.00"||pay!=1||ledger!=1{t.Fatalf("committed accounting mismatch status=%s level=%d spend=%s wallet=%s pay=%d ledger=%d",o.Status,u.MemberLevelID,u.TotalSpent.String(),a.Balance.String(),pay,ledger)}
            _=call()
            _,u,_,pay,ledger=read();if u.TotalSpent.StringFixed(2)!="50.00"||pay!=1||ledger!=1{t.Fatal("repeat payment changed member or wallet ledger")}
        })
    }
}
func TestMemberRechargeCallbackAccountingAtomic(t *testing.T){
    for _,failure:=range []bool{false,true}{
        name:="success";if failure{name="recharge-counter-failure"}
        t.Run(name,func(t *testing.T){
            svc,db:=setupPaymentServiceWalletTest(t)
            levels:=fixtureMemberPaymentService(t,db);svc.SetMemberLevelService(levels)
            basic:=createMemberLevelFixture(t,db,"basic",0,"0",true)
            vip:=createMemberLevelFixture(t,db,"vip",1,"0",false)
            if err:=db.Model(&vip).Update("recharge_threshold",models.NewMoneyFromDecimal(decimal.NewFromInt(80))).Error;err!=nil{t.Fatal(err)}
            user:=createUserFixture(t,db,"recharge-member@example.invalid",basic.ID)
            payment,recharge:=createWalletRechargeFixture(t,db,constants.PaymentStatusPending,constants.WalletRechargeStatusPending)
            if err:=db.Model(recharge).Update("user_id",user.ID).Error;err!=nil{t.Fatal(err)}
            recharge.UserID=user.ID
            if failure{if err:=db.Exec("CREATE TRIGGER fail_member_recharge BEFORE UPDATE OF total_recharged ON users BEGIN SELECT RAISE(ABORT,'synthetic recharge total failure'); END").Error;err!=nil{t.Fatal(err)}}
            call:=func()error{_,err:=svc.HandleCallback(buildWalletRechargeCallbackInput(payment,recharge,constants.PaymentStatusSuccess,"fixture-provider"));return err}
            err:=call()
            if failure{
                var p models.Payment;var r models.WalletRechargeOrder;var u models.User;var ledger int64
                if e:=db.First(&p,payment.ID).Error;e!=nil{t.Fatal(e)}
                if e:=db.First(&r,recharge.ID).Error;e!=nil{t.Fatal(e)}
                if e:=db.First(&u,user.ID).Error;e!=nil{t.Fatal(e)}
                if e:=db.Model(&models.WalletTransaction{}).Where("user_id=?",user.ID).Count(&ledger).Error;e!=nil{t.Fatal(e)}
                if err==nil||p.Status!=constants.PaymentStatusPending||r.Status!=constants.WalletRechargeStatusPending||ledger!=0||!u.TotalRecharged.Decimal.IsZero()||u.MemberLevelID!=basic.ID{t.Fatal("failed recharge member write committed funds or terminal state")}
                if err:=db.Exec("DROP TRIGGER fail_member_recharge").Error;err!=nil{t.Fatal(err)}
                err=call()
            }
            if err!=nil{t.Fatal(err)}
            if err:=call();err!=nil{t.Fatal(err)}
            assertWalletRechargeSuccessState(t,db,payment.ID,recharge.ID,user.ID,recharge.Amount.Decimal)
            var u models.User;var ledger int64
            if err:=db.First(&u,user.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.Model(&models.WalletTransaction{}).Where("user_id=?",user.ID).Count(&ledger).Error;err!=nil{t.Fatal(err)}
            if !u.TotalRecharged.Decimal.Equal(recharge.Amount.Decimal)||u.MemberLevelID!=vip.ID||ledger!=1{t.Fatalf("duplicate/missing member recharge: %s level=%d ledger=%d",u.TotalRecharged.String(),u.MemberLevelID,ledger)}
        })
    }
}

func TestMemberOnlinePaymentRootAccountingAndCallbackAtomic(t *testing.T){
    for _,scenario:=range []string{"single","split","member-write-failure","outbox-write-failure"}{
        t.Run(scenario,func(t *testing.T){
            svc,db:=setupPaymentServiceWalletTest(t)
            levels:=fixtureMemberPaymentService(t,db);svc.SetMemberLevelService(levels)
            basic:=createMemberLevelFixture(t,db,"basic",0,"0",true)
            vip:=createMemberLevelFixture(t,db,"vip",1,"80",false)
            user:=createUserFixture(t,db,"online-member@example.invalid",basic.ID)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            root:=createTestOrder(t,db,user.ID,"member-online-root",decimal.NewFromInt(100))
            family:=[]*models.Order{root}
            if scenario!="single"{
                for i,amount:=range []int64{60,40}{
                    child:=createTestOrder(t,db,user.ID,fmt.Sprintf("member-child-%d",i),decimal.NewFromInt(amount))
                    if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}
                    family=append(family,child)
                }
            }
            refs:=repository.NewDownstreamOrderRefRepository(db)
            ref:=models.DownstreamOrderRef{OrderID:root.ID,ApiCredentialID:1,DownstreamOrderNo:"fixture-member",CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
            if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            svc.downstreamCallbackSvc=NewDownstreamCallbackService(refs,repository.NewOrderRepository(db),nil,nil)
            payment:=models.Payment{OrderID:root.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),Currency:"CNY",Status:constants.PaymentStatusPending}
            if err:=db.Create(&payment).Error;err!=nil{t.Fatal(err)}
            if scenario=="member-write-failure"{if err:=db.Exec("CREATE TRIGGER fail_member_online BEFORE UPDATE OF total_spent ON users BEGIN SELECT RAISE(ABORT,'synthetic spend write failure'); END").Error;err!=nil{t.Fatal(err)}}
            if scenario=="outbox-write-failure"{if err:=db.Exec("CREATE TRIGGER fail_member_online BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'synthetic outbox write failure'); END").Error;err!=nil{t.Fatal(err)}}
            input:=PaymentCallbackInput{PaymentID:payment.ID,OrderNo:root.OrderNo,ChannelID:1,Status:constants.PaymentStatusSuccess,Amount:payment.Amount,Currency:"CNY"}
            read:=func()(models.User,models.Payment,*models.DownstreamOrderRef){
                t.Helper();var u models.User;var p models.Payment
                if err:=db.First(&u,user.ID).Error;err!=nil{t.Fatal(err)}
                if err:=db.First(&p,payment.ID).Error;err!=nil{t.Fatal(err)}
                r,err:=refs.GetByID(ref.ID);if err!=nil||r==nil{t.Fatal(err)}
                return u,p,r
            }
            _,err:=svc.HandleCallback(input)
            if scenario=="member-write-failure"||scenario=="outbox-write-failure"{
                u,p,r:=read()
                if err==nil||p.Status!=constants.PaymentStatusPending||!u.TotalSpent.Decimal.IsZero()||u.MemberLevelID!=basic.ID||r.CallbackRevision!=0{t.Fatal("online payment/member/outbox must rollback together")}
                for _,o:=range family{var current models.Order;if err:=db.First(&current,o.ID).Error;err!=nil||current.Status!=constants.OrderStatusPendingPayment{t.Fatal("family did not rollback")}}
                if err:=db.Exec("DROP TRIGGER fail_member_online").Error;err!=nil{t.Fatal(err)}
                _,err=svc.HandleCallback(input)
            }
            if err!=nil{t.Fatal(err)}
            if _,err:=svc.HandleCallback(input);err!=nil{t.Fatal(err)}
            u,p,r:=read()
            if p.Status!=constants.PaymentStatusSuccess||u.TotalSpent.StringFixed(2)!="100.00"||u.MemberLevelID!=vip.ID||r.CallbackRevision!=1{t.Fatal("online payment counted family more than once or lost accounting")}
        })
    }
}
