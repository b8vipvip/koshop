package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
)

func TestChannelAffiliateOpenChecksCurrentOwnerBeforeProfileCreation(t *testing.T){
    for _,scenario:=range []string{"transferred","rotated","disabled","generation","valid","ordinary"}{
        t.Run(scenario,func(t *testing.T){
            svc,db:=setupAffiliateServiceTest(t)
            if err:=db.AutoMigrate(&models.UserOAuthIdentity{},&models.ChannelClient{});err!=nil{t.Fatal(err)}
            user:=createAffiliateTestUser(t,db,"fixture-owner@example.invalid")
            other:=createAffiliateTestUser(t,db,"fixture-other@example.invalid")
            identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture"}
            if err:=db.Create(identity).Error;err!=nil{t.Fatal(err)}
            client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
            if err:=repository.NewChannelClientRepository(db).Create(client);err!=nil{t.Fatal(err)}
            scope:=NewChannelMutationScope(NewChannelCredentialProof(client),&user,identity)
            var err error
            switch scenario{
            case "transferred":err=db.Model(identity).Update("user_id",other.ID).Error
            case "rotated":err=db.Model(client).Update("channel_secret","replacement-synthetic").Error
            case "disabled":err=db.Model(client).Update("status",0).Error
            case "generation":err=db.Model(&user).Update("token_version",user.TokenVersion+1).Error
            }
            if err!=nil{t.Fatal(err)}
            var profile *models.AffiliateProfile
            if scenario=="ordinary"{profile,err=svc.OpenAffiliate(user.ID)}else{profile,err=svc.OpenChannelAffiliate(user.ID,scope)}
            var count int64
            if lookup:=db.Model(&models.AffiliateProfile{}).Count(&count).Error;lookup!=nil{t.Fatal(lookup)}
            if scenario=="valid"||scenario=="ordinary"{
                if err!=nil||profile==nil||profile.UserID!=user.ID||count!=1{t.Fatalf("valid profile missing: %v",err)}
                again,err:=svc.OpenAffiliate(user.ID)
                if err!=nil||again==nil||again.ID!=profile.ID||again.AffiliateCode!=profile.AffiliateCode{t.Fatal("idempotent reopen changed profile")}
                return
            }
            if !errors.Is(err,ErrChannelMutationAuthority)||profile!=nil||count!=0{t.Fatalf("stale profile opened: count=%d err=%v",count,err)}
        })
    }
}
