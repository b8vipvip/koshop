package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestChannelCancelCannotReleaseWalletForStaleIdentityOrCredential(t *testing.T){
    paySvc,db:=setupPaymentServiceWalletTest(t)
    if err:=db.AutoMigrate(&models.UserOAuthIdentity{},&models.ChannelClient{});err!=nil{t.Fatal(err)}
    createTestUser(t,db,821);createTestUser(t,db,822)
    var user,other models.User
    if err:=db.First(&user,821).Error;err!=nil{t.Fatal(err)}
    if err:=db.First(&other,822).Error;err!=nil{t.Fatal(err)}
    order:=createTestOrder(t,db,user.ID,"channel-cancel",decimal.NewFromInt(10))
    if err:=db.Model(order).Updates(map[string]interface{}{"wallet_paid_amount":models.NewMoneyFromDecimal(decimal.NewFromInt(5)),"online_paid_amount":models.NewMoneyFromDecimal(decimal.NewFromInt(5))}).Error;err!=nil{t.Fatal(err)}
    account:=&models.WalletAccount{UserID:user.ID,Balance:models.NewMoneyFromDecimal(decimal.NewFromInt(45))}
    if err:=db.Create(account).Error;err!=nil{t.Fatal(err)}
    identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture"}
    if err:=db.Create(identity).Error;err!=nil{t.Fatal(err)}
    client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
    clients:=repository.NewChannelClientRepository(db)
    if err:=clients.Create(client);err!=nil{t.Fatal(err)}
    svc:=&OrderService{orderRepo:repository.NewOrderRepository(db),productRepo:repository.NewProductRepository(db),productSKURepo:repository.NewProductSKURepository(db),walletService:paySvc.walletSvc,paymentRepo:repository.NewPaymentRepository(db)}
    proof:=NewChannelCredentialProof(client)
    scope:=NewChannelMutationScope(proof,&user,identity)
    deny:=func(s *ChannelMutationScope){
        t.Helper()
        if got,err:=svc.CancelChannelOrder(order.ID,user.ID,s);got!=nil||!errors.Is(err,ErrChannelMutationAuthority){t.Fatalf("stale cancellation accepted: %v",err)}
        var o models.Order;var a models.WalletAccount;var count int64
        if err:=db.First(&o,order.ID).Error;err!=nil||o.Status!=constants.OrderStatusPendingPayment||o.WalletPaidAmount.StringFixed(2)!="5.00"{t.Fatal("order reservation changed")}
        if err:=db.First(&a,account.ID).Error;err!=nil||a.Balance.StringFixed(2)!="45.00"{t.Fatal("wallet changed")}
        if err:=db.Model(&models.WalletTransaction{}).Count(&count).Error;err!=nil||count!=0{t.Fatal("unexpected refund")}
    }
    deny(nil)
    if err:=db.Model(identity).Update("user_id",other.ID).Error;err!=nil{t.Fatal(err)}
    deny(scope)
    if err:=db.Model(identity).Update("user_id",user.ID).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(client).Update("status",0).Error;err!=nil{t.Fatal(err)}
    deny(scope)
    if err:=db.Model(client).Updates(map[string]interface{}{"status":1,"channel_secret":"new-cipher"}).Error;err!=nil{t.Fatal(err)}
    deny(scope)
    fresh,err:=clients.FindByID(client.ID);if err!=nil||fresh==nil{t.Fatal(err)}
    scope=NewChannelMutationScope(NewChannelCredentialProof(fresh),&user,identity)
    result,err:=svc.CancelChannelOrder(order.ID,user.ID,scope)
    if err!=nil||result==nil||result.Status!=constants.OrderStatusCanceled{t.Fatalf("current authority rejected: %v",err)}
    var a models.WalletAccount
    if err:=db.First(&a,account.ID).Error;err!=nil||a.Balance.StringFixed(2)!="50.00"{t.Fatal("expected exactly one cancellation release")}
}
