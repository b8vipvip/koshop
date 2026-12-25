package service

import (
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestPaidOrderAffiliateCommissionAndOutboxAtomic(t *testing.T){
    for _,scenario:=range []string{"normal","commission-failure","outbox-failure"}{
        t.Run(scenario,func(t *testing.T){
            svc,db:=setupPaymentServiceWalletTest(t)
            if err:=db.AutoMigrate(&models.Setting{},&models.AffiliateProfile{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            createTestUser(t,db,861)
            promoter:=createAffiliateTestUser(t,db,"paid-commission@example.invalid")
            profile:=createAffiliateTestProfile(t,db,promoter.ID,"fixture-paid-affiliate",constants.AffiliateProfileStatusActive)
            settings:=NewSettingService(repository.NewSettingRepository(db))
            if _,err:=settings.UpdateAffiliateSetting(AffiliateSetting{Enabled:true,CommissionRate:20});err!=nil{t.Fatal(err)}
            orders:=repository.NewOrderRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
            affiliate:=NewAffiliateService(repository.NewAffiliateRepository(db),repository.NewUserRepository(db),orders,repository.NewProductRepository(db),settings)
            svc.affiliateSvc=affiliate
            root:=createTestOrder(t,db,861,"paid-affiliate-"+scenario,decimal.NewFromInt(100))
            if err:=db.Model(root).Updates(map[string]interface{}{"affiliate_profile_id":profile.ID,"affiliate_code":profile.AffiliateCode}).Error;err!=nil{t.Fatal(err)}
            product:=models.Product{Slug:"paid-affiliate-product",TitleJSON:models.JSON{"zh-CN":"fixture"},PriceAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),IsAffiliateEnabled:true,IsActive:true,ManualStockTotal:constants.ManualStockUnlimited}
            if err:=db.Create(&product).Error;err!=nil{t.Fatal(err)}
            item:=models.OrderItem{OrderID:root.ID,ProductID:product.ID,TitleJSON:models.JSON{"zh-CN":"fixture"},Quantity:1,TotalPrice:root.TotalAmount,FulfillmentType:constants.FulfillmentTypeManual}
            if err:=db.Create(&item).Error;err!=nil{t.Fatal(err)}
            ref:=models.DownstreamOrderRef{OrderID:root.ID,ApiCredentialID:1,DownstreamOrderNo:"fixture-paid-affiliate",CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
            if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            svc.downstreamCallbackSvc=NewDownstreamCallbackService(refs,orders,nil,nil)
            payment:=models.Payment{OrderID:root.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),Currency:"CNY",Status:constants.PaymentStatusPending}
            if err:=db.Create(&payment).Error;err!=nil{t.Fatal(err)}
            if scenario=="commission-failure"{if err:=db.Exec("CREATE TRIGGER fail_paid_affiliate BEFORE INSERT ON affiliate_commissions BEGIN SELECT RAISE(ABORT,'synthetic commission insert failure'); END").Error;err!=nil{t.Fatal(err)}}
            if scenario=="outbox-failure"{if err:=db.Exec("CREATE TRIGGER fail_paid_affiliate BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'synthetic callback failure'); END").Error;err!=nil{t.Fatal(err)}}
            input:=PaymentCallbackInput{PaymentID:payment.ID,OrderNo:root.OrderNo,ChannelID:1,Status:constants.PaymentStatusSuccess,Amount:payment.Amount,Currency:"CNY"}
            read:=func()(models.Order,models.Payment,*models.DownstreamOrderRef,[]models.AffiliateCommission){
                t.Helper();var o models.Order;var p models.Payment;var commissions []models.AffiliateCommission
                if err:=db.First(&o,root.ID).Error;err!=nil{t.Fatal(err)}
                if err:=db.First(&p,payment.ID).Error;err!=nil{t.Fatal(err)}
                r,err:=refs.GetByID(ref.ID);if err!=nil||r==nil{t.Fatal(err)}
                if err:=db.Find(&commissions).Error;err!=nil{t.Fatal(err)}
                return o,p,r,commissions
            }
            _,err:=svc.HandleCallback(input)
            if scenario!="normal"{
                o,p,r,commissions:=read()
                if err==nil||o.Status!=constants.OrderStatusPendingPayment||p.Status!=constants.PaymentStatusPending||r.CallbackRevision!=0||len(commissions)!=0{t.Fatal("payment, commission and callback did not rollback together")}
                if err:=db.Exec("DROP TRIGGER fail_paid_affiliate").Error;err!=nil{t.Fatal(err)}
                _,err=svc.HandleCallback(input)
            }
            if err!=nil{t.Fatal(err)}
            if _,err:=svc.HandleCallback(input);err!=nil{t.Fatal(err)}
            o,p,r,commissions:=read()
            if o.Status!=constants.OrderStatusPaid||p.Status!=constants.PaymentStatusSuccess||r.CallbackRevision!=1||len(commissions)!=1||commissions[0].OrderID!=root.ID||commissions[0].CommissionAmount.StringFixed(2)!="20.00"{t.Fatal("payment did not commit exact commission and callback once")}
        })
    }
}
