package service

import(
    "fmt"
    "sync"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/testsupport"
    "github.com/shopspring/decimal"
)
func TestCIPostgresAffiliateWithdrawSameRequestReplay(t *testing.T){
    for _,callers:=range []int{8,16}{
        t.Run(fmt.Sprintf("callers-%d",callers),func(t *testing.T){
            db:=testsupport.OpenIsolatedPostgres(t,&models.User{},&models.Order{},&models.AffiliateProfile{},&models.AffiliateWithdrawRequest{},&models.AffiliateCommission{})
            user:=createAffiliateTestUser(t,db,"ci-withdraw@example.invalid")
            profile:=createAffiliateTestProfile(t,db,user.ID,"ci-withdraw",constants.AffiliateProfileStatusActive)
            order:=createTestOrder(t,db,user.ID,"ci-withdraw-order",decimal.NewFromInt(100))
            repo:=repository.NewAffiliateRepository(db);setting:=NewSettingService(newMockSettingRepo())
            if _,err:=setting.UpdateAffiliateSetting(AffiliateSetting{Enabled:true,CommissionRate:20});err!=nil{t.Fatal(err)}
            svc:=NewAffiliateService(repo,repository.NewUserRepository(db),repository.NewOrderRepository(db),nil,setting)
            row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Status:constants.AffiliateCommissionStatusAvailable}
            if err:=repo.CreateCommission(&row);err!=nil{t.Fatal(err)}
            input:=AffiliateWithdrawApplyInput{RequestID:"7f16f8a3-0c35-4d05-a3fc-bb39418710b4",Amount:decimal.NewFromInt(7),Channel:"synthetic",Account:"fixture"}
            type result struct{id uint;replayed bool;err error}
            start:=make(chan struct{});done:=make(chan result,callers);var ready sync.WaitGroup;ready.Add(callers)
            for i:=0;i<callers;i++{go func(){ready.Done();<-start
                row,err:=svc.ApplyWithdraw(user.ID,input)
                r:=result{err:err};if row!=nil{r.id=row.ID;r.replayed=row.RequestReplay};done<-r
            }()}
            ready.Wait();close(start)
            var id uint;fresh:=0
            for i:=0;i<callers;i++{r:=<-done;if r.err!=nil||r.id==0{t.Fatalf("request failed: %v",r.err)};if id==0{id=r.id};if id!=r.id{t.Fatal("different receipt")};if !r.replayed{fresh++}}
            if fresh!=1{t.Fatalf("fresh receipts=%d",fresh)}
            var count int64
            if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate withdrawal request")}
            var commissions []models.AffiliateCommission;if err:=db.Find(&commissions).Error;err!=nil{t.Fatal(err)}
            reserved,available,base:=decimal.Zero,decimal.Zero,decimal.Zero
            for _,c:=range commissions{base=base.Add(c.BaseAmount.Decimal);if c.WithdrawRequestID!=nil{if *c.WithdrawRequestID!=id{t.Fatal("wrong reservation")};reserved=reserved.Add(c.CommissionAmount.Decimal)}else{available=available.Add(c.CommissionAmount.Decimal)}}
            if len(commissions)!=2||!reserved.Equal(decimal.NewFromInt(7))||!available.Equal(decimal.NewFromInt(13))||!base.Equal(decimal.NewFromInt(100)){t.Fatal("reservation split or base incorrect")}
            t.Logf("%d concurrent same-ID synthetic affiliate withdrawals: one reservation=7, available=13, original base=100, %d replays",callers,callers-1)
        })
    }
}
