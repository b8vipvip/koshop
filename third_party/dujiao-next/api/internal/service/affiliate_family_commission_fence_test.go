package service
import (
    "testing"
    "time"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAffiliateFamilyCommissionLatePaymentAndChildRefund(t *testing.T){
    for _,scenario:=range []string{"unpaid","canceled","full-refund-before-hook","partial-before-hook","child-before-hook","child-hook-replay","root-first-child-refund","mixed-refunds","legacy-child"}{
        t.Run(scenario,func(t *testing.T){
            wallet,db:=setupWalletServiceTest(t);createTestUser(t,db,861)
            if err:=db.AutoMigrate(&models.Product{},&models.ProductSKU{});err!=nil{t.Fatal(err)}
            promoter:=createAffiliateTestUser(t,db,"promoter-"+scenario+"@example.invalid")
            profile:=createAffiliateTestProfile(t,db,promoter.ID,"fixture-code",constants.AffiliateProfileStatusActive)
            setting:=NewSettingService(newMockSettingRepo())
            if _,err:=setting.UpdateAffiliateSetting(AffiliateSetting{Enabled:true,CommissionRate:20});err!=nil{t.Fatal(err)}
            orders:=repository.NewOrderRepository(db);repo:=repository.NewAffiliateRepository(db)
            svc:=NewAffiliateService(repo,repository.NewUserRepository(db),orders,repository.NewProductRepository(db),setting)
            wallet.affiliateSvc=svc
            manual:=NewOrderRefundService(orders,repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),svc,nil)
            root:=createTestOrder(t,db,861,"affiliate-root-"+scenario,decimal.NewFromInt(100))
            a:=createTestOrder(t,db,861,"affiliate-a-"+scenario,decimal.NewFromInt(60))
            b:=createTestOrder(t,db,861,"affiliate-b-"+scenario,decimal.NewFromInt(40))
            product:=models.Product{Slug:"affiliate-fixture-"+scenario,TitleJSON:models.JSON{"zh-CN":"fixture"},PriceAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),IsAffiliateEnabled:true,IsActive:true}
            if err:=db.Create(&product).Error;err!=nil{t.Fatal(err)}
            now:=time.Now()
            for _,o:=range []*models.Order{root,a,b}{
                fields:=map[string]interface{}{"status":constants.OrderStatusCompleted,"paid_at":now,"affiliate_profile_id":profile.ID,"affiliate_code":profile.AffiliateCode}
                if o.ID!=root.ID{fields["parent_id"]=root.ID}
                if scenario=="unpaid"{fields["status"]=constants.OrderStatusPendingPayment;fields["paid_at"]=nil}
                if scenario=="canceled"{fields["status"]=constants.OrderStatusCanceled}
                if err:=db.Model(o).Updates(fields).Error;err!=nil{t.Fatal(err)}
            }
            for _,child:=range []*models.Order{a,b}{
                item:=models.OrderItem{OrderID:child.ID,ProductID:product.ID,TitleJSON:models.JSON{"zh-CN":"fixture"},Quantity:1,TotalPrice:child.TotalAmount,FulfillmentType:constants.FulfillmentTypeManual}
                if err:=db.Create(&item).Error;err!=nil{t.Fatal(err)}
            }
            refund:=func(id uint,amount int64,viaWallet bool){
                t.Helper()
                money:=models.NewMoneyFromDecimal(decimal.NewFromInt(amount))
                if viaWallet{if _,_,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{OrderID:id,Amount:money});err!=nil{t.Fatal(err)}}else{if _,_,err:=manual.AdminManualRefund(AdminManualRefundInput{OrderID:id,Amount:money});err!=nil{t.Fatal(err)}}
            }
            paid:=func(id uint){t.Helper();if err:=svc.HandleOrderPaid(id);err!=nil{t.Fatal(err)}}
            wantRows,wantAmount:=1,int64(20)
            switch scenario{
            case "unpaid","canceled":paid(root.ID);wantRows=0;wantAmount=0
            case "full-refund-before-hook":refund(root.ID,100,false);paid(root.ID);wantRows=0;wantAmount=0
            case "partial-before-hook":refund(root.ID,25,true);paid(root.ID);wantAmount=15
            case "child-before-hook":refund(a.ID,25,true);paid(root.ID);wantAmount=15
            case "child-hook-replay":paid(a.ID);paid(root.ID);paid(b.ID)
            case "root-first-child-refund":paid(root.ID);refund(a.ID,25,true);wantAmount=15
            case "mixed-refunds":paid(root.ID);refund(a.ID,25,true);refund(root.ID,25,false);refund(b.ID,10,true);wantAmount=8
            case "legacy-child":
                legacy:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:a.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(60)),RatePercent:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(12)),Status:constants.AffiliateCommissionStatusAvailable}
                if err:=repo.CreateCommission(&legacy);err!=nil{t.Fatal(err)}
                paid(root.ID);wantAmount=12
            }
            var records []models.AffiliateCommission
            if err:=db.Find(&records).Error;err!=nil{t.Fatal(err)}
            total:=decimal.Zero
            for _,r:=range records{total=total.Add(r.CommissionAmount.Decimal);if scenario!="legacy-child"&&r.OrderID!=root.ID{t.Errorf("new commission not canonical root: %d",r.OrderID)}}
            if len(records)!=wantRows||!total.Equal(decimal.NewFromInt(wantAmount)){t.Fatalf("commission rows=%d amount=%s want %d/%d",len(records),total,wantRows,wantAmount)}
        })
    }
}
