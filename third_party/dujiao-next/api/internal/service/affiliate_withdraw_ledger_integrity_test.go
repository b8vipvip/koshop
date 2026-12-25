package service

import (
    "errors"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAffiliateWithdrawReviewExactReservedLedger(t *testing.T){
    for _,scenario:=range []string{"missing","wrong-owner","short","over","wrong-status","zero-row","zero-request","zero-admin","valid-pay","valid-reject","reject-foreign","failed-ledger-write"}{
        t.Run(scenario,func(t *testing.T){
            svc,db:=setupAffiliateServiceTest(t)
            if err:=db.AutoMigrate(&models.Order{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{},&models.Admin{});err!=nil{t.Fatal(err)}
            user:=createAffiliateTestUser(t,db,"payout-fixture@example.invalid")
            profile:=createAffiliateTestProfile(t,db,user.ID,"fixture-review",constants.AffiliateProfileStatusActive)
            other:=createAffiliateTestUser(t,db,"other-payout-fixture@example.invalid")
            foreign:=createAffiliateTestProfile(t,db,other.ID,"fixture-foreign",constants.AffiliateProfileStatusActive)
            admin:=models.Admin{Username:"fixture-reviewer",PasswordHash:"fixture"}
            if err:=db.Create(&admin).Error;err!=nil{t.Fatal(err)}
            order:=createTestOrder(t,db,user.ID,"fixture-review-order",decimal.NewFromInt(100))
            req:=models.AffiliateWithdrawRequest{AffiliateProfileID:profile.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(10)),Channel:"synthetic",Account:"fixture",Status:constants.AffiliateWithdrawStatusPendingReview}
            if scenario=="zero-request"{req.Amount=models.NewMoneyFromDecimal(decimal.Zero)}
            repo:=repository.NewAffiliateRepository(db)
            if err:=repo.CreateWithdraw(&req);err!=nil{t.Fatal(err)}
            row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(10)),Status:constants.AffiliateCommissionStatusAvailable,WithdrawRequestID:&req.ID}
            switch scenario{
            case "wrong-owner","reject-foreign":row.AffiliateProfileID=foreign.ID
            case "short":row.CommissionAmount=models.NewMoneyFromDecimal(decimal.NewFromInt(9))
            case "over":row.CommissionAmount=models.NewMoneyFromDecimal(decimal.NewFromInt(11))
            case "wrong-status":row.Status=constants.AffiliateCommissionStatusWithdrawn
            case "zero-row","zero-request":row.CommissionAmount=models.NewMoneyFromDecimal(decimal.Zero)
            }
            if scenario!="missing"{if err:=repo.CreateCommission(&row);err!=nil{t.Fatal(err)}}
            if scenario=="failed-ledger-write"{if err:=db.Exec("CREATE TRIGGER fail_withdraw_review BEFORE UPDATE OF status ON affiliate_commissions BEGIN SELECT RAISE(ABORT,'fixture write failure'); END").Error;err!=nil{t.Fatal(err)}}
            act:=constants.AffiliateWithdrawActionPay;if scenario=="valid-reject"||scenario=="reject-foreign"{act=constants.AffiliateWithdrawActionReject}
            adminID:=admin.ID;if scenario=="zero-admin"{adminID=0}
            out,err:=svc.ReviewWithdraw(adminID,req.ID,act,"fixture")
            valid:=scenario=="valid-pay"||scenario=="valid-reject"
            var saved models.AffiliateWithdrawRequest
            if e:=db.First(&saved,req.ID).Error;e!=nil{t.Fatal(e)}
            if !valid{
                if err==nil||out!=nil||saved.Status!=constants.AffiliateWithdrawStatusPendingReview||saved.ProcessedBy!=nil{t.Fatal("invalid payout ledger was reviewed")}
                if scenario!="failed-ledger-write"&&!errors.Is(err,ErrAffiliateWithdrawStatusInvalid){t.Fatalf("unexpected ledger error: %v",err)}
                if row.ID!=0{var current models.AffiliateCommission;if e:=db.First(&current,row.ID).Error;e!=nil||current.Status!=row.Status||current.WithdrawRequestID==nil||*current.WithdrawRequestID!=req.ID{t.Fatal("invalid ledger mutated")}}
                return
            }
            if err!=nil||out==nil||saved.ProcessedBy==nil||*saved.ProcessedBy!=admin.ID{t.Fatalf("valid review rejected: %v",err)}
            var current models.AffiliateCommission
            if err:=db.First(&current,row.ID).Error;err!=nil{t.Fatal(err)}
            if scenario=="valid-pay"{if saved.Status!=constants.AffiliateWithdrawStatusPaid||current.Status!=constants.AffiliateCommissionStatusWithdrawn||current.WithdrawRequestID==nil{t.Fatal("valid payout state mismatch")}}else{if saved.Status!=constants.AffiliateWithdrawStatusRejected||current.Status!=constants.AffiliateCommissionStatusAvailable||current.WithdrawRequestID!=nil{t.Fatal("valid rejection state mismatch")}}
            if _,err:=svc.ReviewWithdraw(admin.ID,req.ID,act,"fixture");!errors.Is(err,ErrAffiliateWithdrawStatusInvalid){t.Fatal("terminal review replay accepted")}
        })
    }
}
func TestAffiliateWithdrawSplitPreservesBaseAndCommission(t *testing.T){
    svc,db:=setupAffiliateServiceTest(t)
    if err:=db.AutoMigrate(&models.Order{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{},&models.Admin{});err!=nil{t.Fatal(err)}
    user:=createAffiliateTestUser(t,db,"fixture-split@example.invalid")
    profile:=createAffiliateTestProfile(t,db,user.ID,"fixture-split",constants.AffiliateProfileStatusActive)
    order:=createTestOrder(t,db,user.ID,"fixture-split-order",decimal.NewFromInt(100))
    repo:=repository.NewAffiliateRepository(db)
    row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),RatePercent:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Status:constants.AffiliateCommissionStatusAvailable}
    if err:=repo.CreateCommission(&row);err!=nil{t.Fatal(err)}
    req,err:=svc.ApplyWithdraw(user.ID,AffiliateWithdrawApplyInput{Amount:decimal.NewFromInt(7),Channel:"synthetic",Account:"fixture"})
    if err!=nil||req==nil{t.Fatal(err)}
    rows,err:=repo.ListCommissionsByOrder(order.ID,nil);if err!=nil||len(rows)!=2{t.Fatalf("split rows=%d err=%v",len(rows),err)}
    for _,r:=range rows{
        if r.WithdrawRequestID!=nil{
            if *r.WithdrawRequestID!=req.ID||r.BaseAmount.StringFixed(2)!="35.00"||r.CommissionAmount.StringFixed(2)!="7.00"{t.Fatalf("bound split base/amount=%s/%s",r.BaseAmount.String(),r.CommissionAmount.String())}
        }else if r.BaseAmount.StringFixed(2)!="65.00"||r.CommissionAmount.StringFixed(2)!="13.00"{t.Fatalf("unbound split base/amount=%s/%s",r.BaseAmount.String(),r.CommissionAmount.String())}
    }
}
