package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestDownstreamPaymentChecksCurrentScopeBeforeWalletDebit(t *testing.T) {
    svc,db:=setupPaymentServiceWalletTest(t)
    if err:=db.AutoMigrate(&models.ApiCredential{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"ci-scope-wallet@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    order:=createTestOrder(t,db,user.ID,"ci-scope-wallet",decimal.NewFromInt(20))
    account:=&models.WalletAccount{UserID:user.ID,Balance:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
    if err:=db.Create(account).Error;err!=nil{t.Fatal(err)}
    repo:=repository.NewApiCredentialRepository(db)
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"ci-wallet-key",ApiSecret:"ci-wallet-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true}
    if err:=repo.Create(cred);err!=nil{t.Fatal(err)}
    ref:=&models.DownstreamOrderRef{OrderID:order.ID,ApiCredentialID:cred.ID,DownstreamOrderNo:"ci-wallet-ref",TraceID:"ci-trace",CallbackURL:"https://example.invalid/callback"}
    if err:=repository.NewDownstreamOrderRefRepository(db).Create(ref);err!=nil{t.Fatal(err)}
    proof,err:=repo.GetByApiKey(cred.ApiKey);if err!=nil||proof==nil{t.Fatal("credential fixture missing")}
    scope:=&DownstreamOrderScope{Credential:proof,OrderNo:ref.DownstreamOrderNo,TraceID:ref.TraceID,CallbackURL:ref.CallbackURL}
    pay:=func(s *DownstreamOrderScope)(*CreatePaymentResult,error){return svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,UseBalance:true,DownstreamScope:s})}
    assertUnpaid:=func(){
        t.Helper()
        var current models.WalletAccount
        if err:=db.First(&current,account.ID).Error;err!=nil||!current.Balance.Decimal.Equal(decimal.NewFromInt(100)){t.Fatal("rejected call changed balance")}
        for _,m:=range []interface{}{&models.Payment{},&models.WalletTransaction{}}{var n int64;if err:=db.Model(m).Count(&n).Error;err!=nil||n!=0{t.Fatalf("rejected call persisted %T",m)}}
        var locked models.Order
        if err:=db.First(&locked,order.ID).Error;err!=nil||locked.Status!=constants.OrderStatusPendingPayment{t.Fatal("rejected call changed order")}
    }
    wrong:=*scope;wrong.OrderNo="ci-unrelated"
    if r,err:=pay(&wrong);r!=nil||!errors.Is(err,ErrDownstreamOrderAuthority){t.Fatalf("wrong ref accepted: %v",err)}
    assertUnpaid()
    if err:=db.Model(&models.ApiCredential{}).Where("id = ?",cred.ID).UpdateColumn("api_secret","ci-new-secret").Error;err!=nil{t.Fatal(err)}
    if r,err:=pay(scope);r!=nil||!errors.Is(err,ErrDownstreamOrderAuthority){t.Fatalf("rotated credential accepted: %v",err)}
    assertUnpaid()
    proof,err=repo.GetByApiKey(cred.ApiKey);if err!=nil||proof==nil{t.Fatal(err)}
    scope.Credential=proof
    if err:=db.Model(&models.User{}).Where("id = ?",user.ID).UpdateColumn("token_version",user.TokenVersion+1).Error;err!=nil{t.Fatal(err)}
    if r,err:=pay(scope);r!=nil||!errors.Is(err,ErrDownstreamOrderAuthority){t.Fatalf("retired account generation accepted: %v",err)}
    assertUnpaid()
    proof,err=repo.GetByApiKey(cred.ApiKey);if err!=nil||proof==nil{t.Fatal(err)}
    scope.Credential=proof
    if r,err:=pay(scope);err!=nil||r==nil||!r.OrderPaid{t.Fatalf("current wallet payment rejected: %v",err)}
    if r,err:=pay(scope);err==nil||r!=nil{t.Fatal("paid order was charged again")}
    var paid models.WalletAccount
    if err:=db.First(&paid,account.ID).Error;err!=nil||!paid.Balance.Decimal.Equal(decimal.NewFromInt(80)){t.Fatal("wallet debit not exactly once")}
    for _,m:=range []interface{}{&models.Payment{},&models.WalletTransaction{}}{var n int64;if err:=db.Model(m).Count(&n).Error;err!=nil||n!=1{t.Fatalf("expected exactly one %T, got %d, err=%v",m,n,err)}}
}
