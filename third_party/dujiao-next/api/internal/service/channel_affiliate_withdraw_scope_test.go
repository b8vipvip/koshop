package service

import (
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

type affiliateWithdrawBeforeTxRepo struct{
    repository.AffiliateRepository
    before func()error
}
func(r *affiliateWithdrawBeforeTxRepo)Transaction(fn func(*gorm.DB)error)error{
    if r.before!=nil{if err:=r.before();err!=nil{return err}}
    return r.AffiliateRepository.Transaction(fn)
}
func TestChannelAffiliateWithdrawRejectsStaleAuthorityBeforeReservation(t *testing.T){
    for _,scenario:=range []string{"identity-transfer","credential-rotation","credential-key-rotation","channel-type-change","disabled-channel","user-generation","valid","ordinary"}{
        t.Run(scenario,func(t *testing.T){
            svc,db:=setupAffiliateServiceTest(t)
            if err:=db.AutoMigrate(&models.UserOAuthIdentity{},&models.ChannelClient{},&models.AffiliateWithdrawRequest{},&models.AffiliateCommission{},&models.Order{},&models.OrderItem{});err!=nil{t.Fatal(err)}
            user:=createAffiliateTestUser(t,db,"fixture-owner@example.invalid")
            other:=createAffiliateTestUser(t,db,"fixture-other@example.invalid")
            profile:=createAffiliateTestProfile(t,db,user.ID,"FIXTURE1",constants.AffiliateProfileStatusActive)
            otherProfile:=createAffiliateTestProfile(t,db,other.ID,"FIXTURE2",constants.AffiliateProfileStatusActive)
            identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture"}
            if err:=db.Create(identity).Error;err!=nil{t.Fatal(err)}
            client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
            if err:=repository.NewChannelClientRepository(db).Create(client);err!=nil{t.Fatal(err)}
            scope:=NewChannelMutationScope(NewChannelCredentialProof(client),&user,identity)
            now:=time.Now().Add(-time.Hour)
            amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(25))
            for _,p:=range []models.AffiliateProfile{profile,otherProfile}{
                row:=&models.AffiliateCommission{AffiliateProfileID:p.ID,OrderID:p.ID,CommissionType:"fixture",CommissionAmount:amount,Status:constants.AffiliateCommissionStatusPendingConfirm,ConfirmAt:&now}
                if err:=db.Create(row).Error;err!=nil{t.Fatal(err)}
            }
            svc.repo=&affiliateWithdrawBeforeTxRepo{AffiliateRepository:svc.repo,before:func()error{
                switch scenario{
                case "identity-transfer":return db.Model(identity).Update("user_id",other.ID).Error
                case "credential-rotation":return db.Model(client).Update("channel_secret","replaced-synthetic").Error
                case "credential-key-rotation":return db.Model(client).Update("channel_key","rotated-synthetic-key").Error
                case "channel-type-change":return db.Model(client).Update("channel_type","discord").Error
                case "disabled-channel":return db.Model(client).Update("status",0).Error
                case "user-generation":return db.Model(&user).Update("token_version",user.TokenVersion+1).Error
                default:return nil
                }
            }}
            input:=AffiliateWithdrawApplyInput{Amount:decimal.NewFromInt(10),Channel:"fixture",Account:"synthetic-account"}
            var row *models.AffiliateWithdrawRequest;var err error
            if scenario=="ordinary"{row,err=svc.ApplyWithdraw(user.ID,input)}else{row,err=svc.ApplyChannelWithdraw(user.ID,input,scope)}
            var requests int64
            if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&requests).Error;err!=nil{t.Fatal(err)}
            var otherRow models.AffiliateCommission
            if err:=db.Where("affiliate_profile_id=?",otherProfile.ID).First(&otherRow).Error;err!=nil{t.Fatal(err)}
            if otherRow.Status!=constants.AffiliateCommissionStatusPendingConfirm{t.Error("unrelated account commission changed")}
            if scenario=="valid"||scenario=="ordinary"{
                if err!=nil||row==nil||requests!=1||row.Amount.StringFixed(2)!="10.00"{t.Fatalf("valid synthetic withdrawal reservation failed: %v",err)}
                var own []models.AffiliateCommission
                if err:=db.Where("affiliate_profile_id=?",profile.ID).Find(&own).Error;err!=nil{t.Fatal(err)}
                if len(own)!=2{t.Fatalf("expected exact split: %d",len(own))}
                return
            }
            var own models.AffiliateCommission
            if err:=db.Where("affiliate_profile_id=?",profile.ID).First(&own).Error;err!=nil{t.Fatal(err)}
            if !errors.Is(err,ErrChannelMutationAuthority)||row!=nil||requests!=0||own.Status!=constants.AffiliateCommissionStatusPendingConfirm||own.WithdrawRequestID!=nil{t.Fatalf("stale authority changed reservation: %v requests=%d",err,requests)}
        })
    }
}
