package service

import(
    "fmt"
    "sync"
    "testing"
    "time"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/testsupport"
    "github.com/shopspring/decimal"
)
func TestCIPostgresAffiliatePaidRefundFamilyRace(t *testing.T){
    for _,callers:=range []int{8,16}{
        t.Run(fmt.Sprintf("callers-%d",callers),func(t *testing.T){
            db:=testsupport.OpenIsolatedPostgres(t,&models.User{},&models.Category{},&models.Product{},&models.ProductSKU{},&models.Order{},&models.OrderItem{},&models.Fulfillment{},&models.AffiliateProfile{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{},&models.WalletAccount{},&models.WalletTransaction{},&models.OrderRefundRecord{})
            createTestUser(t,db,861)
            promoter:=createAffiliateTestUser(t,db,"ci-affiliate@example.invalid")
            profile:=createAffiliateTestProfile(t,db,promoter.ID,"CI-FAMILY",constants.AffiliateProfileStatusActive)
            setting:=NewSettingService(newMockSettingRepo())
            if _,err:=setting.UpdateAffiliateSetting(AffiliateSetting{Enabled:true,CommissionRate:20});err!=nil{t.Fatal(err)}
            orders:=repository.NewOrderRepository(db);repo:=repository.NewAffiliateRepository(db);users:=repository.NewUserRepository(db);records:=repository.NewOrderRefundRecordRepository(db)
            svc:=NewAffiliateService(repo,users,orders,repository.NewProductRepository(db),setting)
            wallet:=NewWalletService(repository.NewWalletRepository(db),orders,records,users,svc,nil)
            root:=createTestOrder(t,db,861,"ci-affiliate-root",decimal.NewFromInt(100))
            a:=createTestOrder(t,db,861,"ci-affiliate-a",decimal.NewFromInt(60))
            b:=createTestOrder(t,db,861,"ci-affiliate-b",decimal.NewFromInt(40))
            category:=models.Category{Slug:"ci-affiliate-category",NameJSON:models.JSON{"en-US":"fixture"}}
            if err:=db.Create(&category).Error;err!=nil{t.Fatal(err)}
            product:=models.Product{CategoryID:category.ID,Slug:"ci-affiliate-product",TitleJSON:models.JSON{"en-US":"fixture"},IsAffiliateEnabled:true,IsActive:true,FulfillmentType:constants.FulfillmentTypeManual}
            if err:=db.Create(&product).Error;err!=nil{t.Fatal(err)}
            sku:=models.ProductSKU{ProductID:product.ID,SKUCode:"ci-affiliate-sku",ManualStockTotal:10,IsActive:true}
            if err:=db.Create(&sku).Error;err!=nil{t.Fatal(err)}
            now:=time.Now()
            for _,o:=range []*models.Order{root,a,b}{
                fields:=map[string]interface{}{"status":constants.OrderStatusCompleted,"paid_at":now,"affiliate_profile_id":profile.ID,"affiliate_code":profile.AffiliateCode}
                if o.ID!=root.ID{fields["parent_id"]=root.ID}
                if err:=db.Model(o).Updates(fields).Error;err!=nil{t.Fatal(err)}
            }
            for _,child:=range []*models.Order{a,b}{
                item:=models.OrderItem{OrderID:child.ID,ProductID:product.ID,SKUID:sku.ID,TitleJSON:models.JSON{"en-US":"fixture"},Quantity:1,TotalPrice:child.TotalAmount,FulfillmentType:constants.FulfillmentTypeManual}
                if err:=db.Create(&item).Error;err!=nil{t.Fatal(err)}
            }
            start:=make(chan struct{});done:=make(chan error,callers);var ready sync.WaitGroup;ready.Add(callers)
            for i:=0;i<callers;i++{go func(i int){ready.Done();<-start
                if i%2==0{ids:=[]uint{root.ID,a.ID,b.ID};done<-svc.HandleOrderPaid(ids[(i/2)%len(ids)]);return}
                _,_,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{AdminID:11,RequestID:"7f16f8a3-0c35-4d05-a3fc-bb39418710a9",OrderID:a.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Remark:"fixture"})
                done<-err
            }(i)}
            ready.Wait();close(start)
            for i:=0;i<callers;i++{if err:=<-done;err!=nil{t.Fatal(err)}}
            var commissions []models.AffiliateCommission
            if err:=db.Find(&commissions).Error;err!=nil{t.Fatal(err)}
            if len(commissions)!=1||commissions[0].OrderID!=root.ID||commissions[0].CommissionAmount.StringFixed(2)!="16.00"||commissions[0].BaseAmount.StringFixed(2)!="80.00"{t.Fatalf("unexpected family commission: %#v",commissions)}
            var count int64
            if err:=db.Model(&models.OrderRefundRecord{}).Count(&count).Error;err!=nil||count!=1{t.Fatalf("refund count=%d %v",count,err)}
            if err:=db.Model(&models.WalletTransaction{}).Count(&count).Error;err!=nil||count!=1{t.Fatalf("wallet ledger count=%d %v",count,err)}
            t.Logf("%d concurrent synthetic paid hooks and same-ID child refund requests: one root commission=16, base=80, one refund",callers)
        })
    }
}
