package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/payment/provider"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestChannelRechargeReservationRequiresCurrentBindingAndCredential(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    if err:=db.AutoMigrate(&models.UserOAuthIdentity{},&models.ChannelClient{});err!=nil{t.Fatal(err)}
    createTestUser(t,db,801)
    createTestUser(t,db,802)
    var user,other models.User
    if err:=db.First(&user,801).Error;err!=nil{t.Fatal(err)}
    if err:=db.First(&other,802).Error;err!=nil{t.Fatal(err)}
    identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture"}
    if err:=db.Create(identity).Error;err!=nil{t.Fatal(err)}
    client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
    clients:=repository.NewChannelClientRepository(db)
    if err:=clients.Create(client);err!=nil{t.Fatal(err)}
    channel:=&models.PaymentChannel{ProviderType:constants.PaymentProviderOfficial,ChannelType:constants.PaymentChannelTypeWechat,InteractionMode:constants.PaymentInteractionQR,IsActive:true}
    if err:=db.Create(channel).Error;err!=nil{t.Fatal(err)}
    calls:=0
    svc.paymentProviderRegistry.Register(channel.ProviderType,channel.ChannelType,emptyProviderRefProvider{onCreate:func(in provider.CreateInput){
        calls++
        var recharge models.WalletRechargeOrder
        if err:=db.Where("payment_id = ?",in.PaymentID).First(&recharge).Error;err!=nil||recharge.UserID!=user.ID{t.Fatal("provider called before exact reservation")}
    }})
    proof:=NewChannelCredentialProof(client)
    scope:=NewChannelMutationScope(proof,&user,identity)
    input:=CreateWalletRechargePaymentInput{UserID:user.ID,ChannelID:channel.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(10)),Currency:"CNY"}
    deny:=func(s *ChannelMutationScope){
        t.Helper()
        if got,err:=svc.CreateChannelWalletRechargePayment(input,s);got!=nil||!errors.Is(err,ErrChannelMutationAuthority){t.Fatalf("stale recharge authority accepted: %v",err)}
        var count int64
        if err:=db.Model(&models.Payment{}).Count(&count).Error;err!=nil||count!=0{t.Fatal("payment row created")}
        if err:=db.Model(&models.WalletRechargeOrder{}).Count(&count).Error;err!=nil||count!=0||calls!=0{t.Fatal("recharge row or provider operation created")}
    }
    deny(nil)
    if err:=db.Model(identity).Update("user_id",other.ID).Error;err!=nil{t.Fatal(err)}
    deny(scope)
    if err:=db.Model(identity).Update("user_id",user.ID).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(&user).Update("token_version",user.TokenVersion+1).Error;err!=nil{t.Fatal(err)}
    deny(scope)
    if err:=db.First(&user,user.ID).Error;err!=nil{t.Fatal(err)}
    scope=NewChannelMutationScope(proof,&user,identity)
    if err:=db.Model(client).Update("channel_secret","replacement").Error;err!=nil{t.Fatal(err)}
    deny(scope)
    fresh,err:=clients.FindByID(client.ID);if err!=nil||fresh==nil{t.Fatal(err)}
    scope=NewChannelMutationScope(NewChannelCredentialProof(fresh),&user,identity)
    result,err:=svc.CreateChannelWalletRechargePayment(input,scope)
    if err!=nil||result==nil||result.Recharge==nil||result.Payment==nil||result.Recharge.UserID!=user.ID||calls!=1{t.Fatalf("current authority denied: %v",err)}
}
