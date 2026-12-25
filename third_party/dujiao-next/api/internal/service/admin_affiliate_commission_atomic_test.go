package service

import (
    "fmt"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAdminPaidAffiliateCommissionMemberCallbackAtomic(t *testing.T){
    for _,scenario:=range []string{"single","parent","commission-failure","outbox-failure","incomplete-child"}{
        t.Run(scenario,func(t *testing.T){
            _,db:=setupPaymentServiceWalletTest(t)
            levels:=fixtureMemberPaymentService(t,db)
            basic:=createMemberLevelFixture(t,db,"basic",0,"0",true)
            vip:=createMemberLevelFixture(t,db,"vip",1,"40",false)
            user:=createUserFixture(t,db,"admin-affiliate-member@example.invalid",basic.ID)
            if err:=db.AutoMigrate(&models.Setting{},&models.AffiliateProfile{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            promoter:=createAffiliateTestUser(t,db,"admin-affiliate-promoter@example.invalid")
            profile:=createAffiliateTestProfile(t,db,promoter.ID,"fixture-admin-affiliate",constants.AffiliateProfileStatusActive)
            settings:=NewSettingService(repository.NewSettingRepository(db))
            if _,err:=settings.UpdateAffiliateSetting(AffiliateSetting{Enabled:true,CommissionRate:20});err!=nil{t.Fatal(err)}
            orders:=repository.NewOrderRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
            affiliate:=NewAffiliateService(repository.NewAffiliateRepository(db),repository.NewUserRepository(db),orders,repository.NewProductRepository(db),settings)
            root:=createTestOrder(t,db,user.ID,"admin-affiliate-root-"+scenario,decimal.NewFromInt(100))
            family:=[]*models.Order{root}
            if scenario!="single"{
                for i,amount:=range []int64{60,40}{
                    child:=createTestOrder(t,db,user.ID,fmt.Sprintf("admin-affiliate-child-%d",i),decimal.NewFromInt(amount))
                    if err:=db.Model(child).Update("parent_id",root.ID).Error;err!=nil{t.Fatal(err)}
                    family=append(family,child)
                }
            }
            target:=root;if scenario=="incomplete-child"{target=family[1]}
            product:=models.Product{Slug:"admin-affiliate-product",TitleJSON:models.JSON{"zh-CN":"fixture"},PriceAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),IsAffiliateEnabled:true,IsActive:true,ManualStockTotal:constants.ManualStockUnlimited}
            if err:=db.Create(&product).Error;err!=nil{t.Fatal(err)}
            for _,o:=range family{
                if err:=db.Model(o).Updates(map[string]interface{}{"affiliate_profile_id":profile.ID,"affiliate_code":profile.AffiliateCode}).Error;err!=nil{t.Fatal(err)}
                if len(family)==1||o.ID!=root.ID{
                    item:=models.OrderItem{OrderID:o.ID,ProductID:product.ID,TitleJSON:models.JSON{"zh-CN":"fixture"},Quantity:1,TotalPrice:o.TotalAmount,FulfillmentType:constants.FulfillmentTypeManual}
                    if err:=db.Create(&item).Error;err!=nil{t.Fatal(err)}
                }
                ref:=models.DownstreamOrderRef{OrderID:o.ID,ApiCredentialID:1,DownstreamOrderNo:o.OrderNo,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
                if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            }
            svc:=&OrderService{orderRepo:orders,productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db),memberLevelService:levels,affiliateSvc:affiliate}
            svc.SetDownstreamCallbackService(NewDownstreamCallbackService(refs,orders,nil,nil))
            failure:=scenario=="commission-failure"||scenario=="outbox-failure"
            if scenario=="commission-failure"{if err:=db.Exec("CREATE TRIGGER fail_admin_affiliate BEFORE INSERT ON affiliate_commissions BEGIN SELECT RAISE(ABORT,'synthetic affiliate write failure'); END").Error;err!=nil{t.Fatal(err)}}
            if scenario=="outbox-failure"{if err:=db.Exec("CREATE TRIGGER fail_admin_affiliate BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'synthetic outbox failure'); END").Error;err!=nil{t.Fatal(err)}}
            call:=func()error{_,err:=svc.UpdateOrderStatus(target.ID,constants.OrderStatusPaid);return err}
            err:=call()
            if failure{
                var current models.User;var count int64
                if e:=db.First(&current,user.ID).Error;e!=nil{t.Fatal(e)}
                if e:=db.Model(&models.AffiliateCommission{}).Count(&count).Error;e!=nil{t.Fatal(e)}
                if err==nil||count!=0||!current.TotalSpent.Decimal.IsZero()||current.MemberLevelID!=basic.ID{t.Fatal("failed administrator payment committed member or commission")}
                for _,o:=range family{
                    var saved models.Order;if e:=db.First(&saved,o.ID).Error;e!=nil||saved.Status!=constants.OrderStatusPendingPayment{t.Fatal("family status not rolled back")}
                    ref,e:=refs.GetByOrderID(o.ID);if e!=nil||ref==nil||ref.CallbackRevision!=0{t.Fatal("callback not rolled back")}
                }
                if err:=db.Exec("DROP TRIGGER fail_admin_affiliate").Error;err!=nil{t.Fatal(err)}
                err=call()
            }
            if err!=nil{t.Fatal(err)}
            if err:=call();err!=nil{t.Fatal(err)}
            var current models.User;var commissions []models.AffiliateCommission
            if err:=db.First(&current,user.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.Find(&commissions).Error;err!=nil{t.Fatal(err)}
            if current.TotalSpent.StringFixed(2)!=target.TotalAmount.StringFixed(2)||current.MemberLevelID!=vip.ID{t.Fatal("member accounting not exact")}
            if scenario=="incomplete-child"{
                if len(commissions)!=0{t.Fatal("incomplete child minted whole family commission")}
            }else if len(commissions)!=1||commissions[0].OrderID!=root.ID||commissions[0].CommissionAmount.StringFixed(2)!="20.00"{t.Fatalf("canonical commission mismatch: %#v",commissions)}
        })
    }
}
