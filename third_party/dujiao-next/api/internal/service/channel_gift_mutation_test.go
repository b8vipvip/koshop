package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestChannelGiftCardMutationRejectsStaleAuthority(t *testing.T) {
    svc, _, db := setupGiftCardServiceTest(t)
    if err := db.AutoMigrate(&models.UserOAuthIdentity{}, &models.ChannelClient{}); err != nil { t.Fatal(err) }
    seedGiftCardUser(t, db, 1001)
    seedGiftCardUser(t, db, 1002)
    var user, target models.User
    if err := db.First(&user,1001).Error; err != nil { t.Fatal(err) }
    if err := db.First(&target,1002).Error; err != nil { t.Fatal(err) }
    identity := &models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture"}
    if err := db.Create(identity).Error; err != nil { t.Fatal(err) }
    client := &models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"synthetic",ChannelSecret:"old-cipher",Status:1}
    repo := repository.NewChannelClientRepository(db)
    if err := repo.Create(client); err != nil { t.Fatal(err) }
    proof := NewChannelCredentialProof(client)
    scope := NewChannelMutationScope(proof,&user,identity)
    batch,_,err := svc.GenerateGiftCards(GenerateGiftCardsInput{Name:"fixture",Quantity:1,Amount:models.NewMoneyFromDecimal(decimal.RequireFromString("12.34"))})
    if err != nil { t.Fatal(err) }
    var card models.GiftCard
    if err := db.Where("batch_id = ?",batch.ID).First(&card).Error; err != nil { t.Fatal(err) }
    reject := func(s *ChannelMutationScope) {
        t.Helper()
        got,account,txn,err := svc.RedeemChannelGiftCard(GiftCardRedeemInput{UserID:user.ID,Code:card.Code},s)
        if !errors.Is(err,ErrChannelMutationAuthority) || got!=nil || account!=nil || txn!=nil { t.Fatalf("stale authority accepted: %v",err) }
        var current models.GiftCard
        if err := db.First(&current,card.ID).Error;err!=nil{t.Fatal(err)}
        if current.Status!=models.GiftCardStatusActive || current.RedeemedUserID!=nil { t.Fatal("card consumed") }
        var count int64
        if err := db.Model(&models.WalletTransaction{}).Count(&count).Error;err!=nil||count!=0{t.Fatalf("ledger mutated: %d %v",count,err)}
    }
    reject(nil)
    if err := db.Model(identity).Update("user_id",target.ID).Error;err!=nil{t.Fatal(err)}
    reject(scope)
    if err := db.Model(identity).Update("user_id",user.ID).Error;err!=nil{t.Fatal(err)}
    if err := db.Model(&user).Update("token_version",user.TokenVersion+1).Error;err!=nil{t.Fatal(err)}
    reject(scope)
    if err := db.First(&user,user.ID).Error;err!=nil{t.Fatal(err)}
    scope = NewChannelMutationScope(proof,&user,identity)
    if err := db.Model(client).Update("status",0).Error;err!=nil{t.Fatal(err)}
    reject(scope)
    if err := db.Model(client).Updates(map[string]interface{}{"status":1,"channel_secret":"new-cipher"}).Error;err!=nil{t.Fatal(err)}
    reject(scope)
    current,err:=repo.FindByID(client.ID);if err!=nil||current==nil{t.Fatal(err)}
    fresh:=NewChannelMutationScope(NewChannelCredentialProof(current),&user,identity)
    got,account,txn,err:=svc.RedeemChannelGiftCard(GiftCardRedeemInput{UserID:user.ID,Code:card.Code},fresh)
    if err!=nil||got==nil||account==nil||txn==nil||account.Balance.StringFixed(2)!="12.34"{t.Fatalf("current scope redemption failed: %v",err)}
    _,_,_,err=svc.RedeemChannelGiftCard(GiftCardRedeemInput{UserID:user.ID,Code:card.Code},fresh)
    if !errors.Is(err,ErrGiftCardRedeemed){t.Fatalf("duplicate redemption: %v",err)}
}
