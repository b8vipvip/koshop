package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestChannelOrderPaymentDoesNotDebitStaleOrForeignAuthority(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    if err:=db.AutoMigrate(&models.UserOAuthIdentity{},&models.ChannelClient{});err!=nil{t.Fatal(err)}
    createTestUser(t,db,811);createTestUser(t,db,812)
    var user,other models.User
    if err:=db.First(&user,811).Error;err!=nil{t.Fatal(err)}
    if err:=db.First(&other,812).Error;err!=nil{t.Fatal(err)}
    order:=createTestOrder(t,db,user.ID,"channel-own",decimal.NewFromInt(10))
    foreign:=createTestOrder(t,db,other.ID,"channel-foreign",decimal.NewFromInt(10))
    for _,u:=range []models.User{user,other}{
        if err:=db.Create(&models.WalletAccount{UserID:u.ID,Balance:models.NewMoneyFromDecimal(decimal.NewFromInt(50))}).Error;err!=nil{t.Fatal(err)}
    }
    identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture"}
    if err:=db.Create(identity).Error;err!=nil{t.Fatal(err)}
    client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
    clients:=repository.NewChannelClientRepository(db)
    if err:=clients.Create(client);err!=nil{t.Fatal(err)}
    proof:=NewChannelCredentialProof(client)
    scope:=NewChannelMutationScope(proof,&user,identity)
    input:=CreatePaymentInput{OrderID:order.ID,UseBalance:true}
    deny:=func(in CreatePaymentInput,s *ChannelMutationScope){
        t.Helper()
        if got,err:=svc.CreateChannelPayment(in,s);got!=nil||!errors.Is(err,ErrChannelMutationAuthority){t.Fatalf("stale/foreign payment accepted: %v",err)}
        var n int64
        if err:=db.Model(&models.Payment{}).Count(&n).Error;err!=nil||n!=0{t.Fatal("unauthorized payment row")}
        if err:=db.Model(&models.WalletTransaction{}).Count(&n).Error;err!=nil||n!=0{t.Fatal("unauthorized debit")}
        var accounts []models.WalletAccount
        if err:=db.Find(&accounts).Error;err!=nil{t.Fatal(err)}
        for _,a:=range accounts{if a.Balance.StringFixed(2)!="50.00"{t.Fatal("wallet mutated")}}
    }
    deny(input,nil)
    wrong:=input;wrong.OrderID=foreign.ID;deny(wrong,scope)
    if err:=db.Model(identity).Update("user_id",other.ID).Error;err!=nil{t.Fatal(err)}
    deny(input,scope)
    if err:=db.Model(identity).Update("user_id",user.ID).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(&user).Update("token_version",user.TokenVersion+1).Error;err!=nil{t.Fatal(err)}
    deny(input,scope)
    if err:=db.First(&user,user.ID).Error;err!=nil{t.Fatal(err)}
    scope=NewChannelMutationScope(proof,&user,identity)
    if err:=db.Model(client).Update("channel_secret","new-cipher").Error;err!=nil{t.Fatal(err)}
    deny(input,scope)
    fresh,err:=clients.FindByID(client.ID);if err!=nil||fresh==nil{t.Fatal(err)}
    scope=NewChannelMutationScope(NewChannelCredentialProof(fresh),&user,identity)
    result,err:=svc.CreateChannelPayment(input,scope)
    if err!=nil||result==nil||!result.OrderPaid||result.WalletPaidAmount.StringFixed(2)!="10.00"{t.Fatalf("current owned payment denied: %v",err)}
    var account models.WalletAccount
    if err:=db.Where("user_id = ?",user.ID).First(&account).Error;err!=nil||account.Balance.StringFixed(2)!="40.00"{t.Fatal("expected exactly one owned debit")}
    var foreignCurrent models.Order
    if err:=db.First(&foreignCurrent,foreign.ID).Error;err!=nil||foreignCurrent.Status!=constants.OrderStatusPendingPayment{t.Fatal("foreign order changed")}
}
