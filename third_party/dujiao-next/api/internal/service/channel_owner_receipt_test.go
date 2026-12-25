package service

import(
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
)
func TestChannelReceiptOwnerRejectsTransferButNotProfileOnlyRefresh(t *testing.T){
    auth,_,_,db:=newUser2FATestServices(t)
    previous:=&models.User{Email:"telegram_424242@login.local",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    target:=&models.User{Email:"receipt-target@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    for _,u:=range []*models.User{previous,target}{if err:=db.Create(u).Error;err!=nil{t.Fatal(err)}}
    repo:=repository.NewUserOAuthIdentityRepository(db)
    auth.userOAuthIdentityRepo=repo
    identity:=&models.UserOAuthIdentity{UserID:previous.ID,Provider:"telegram",ProviderUserID:"424242",Username:"fixture"}
    if err:=repo.Create(identity);err!=nil{t.Fatal(err)}
    if err:=auth.ValidateTelegramChannelOwner(previous,identity);err!=nil{t.Fatal(err)}
    refreshed:=*identity;refreshed.Username="synthetic-refresh";refreshed.UpdatedAt=time.Now()
    if ok,err:=repo.UpdateProfileIfCurrent(identity,&refreshed);err!=nil||!ok{t.Fatal("fixture refresh failed")}
    if err:=auth.ValidateTelegramChannelOwner(previous,identity);err!=nil{t.Fatal("profile-only refresh invalidated current owner proof")}
    current,err:=repo.GetByProviderUserID("telegram","424242");if err!=nil||current==nil{t.Fatal("mapping unavailable")}
    moved:=*current;moved.UserID=target.ID;moved.UpdatedAt=time.Now()
    if ok,err:=repo.MoveIfCurrent(current,&moved,previous,target);err!=nil||!ok{t.Fatal("fixture transfer failed")}
    if err:=auth.ValidateTelegramChannelOwner(previous,identity);!errors.Is(err,ErrUserOAuthIdentityExists){t.Fatal("retired owner received read proof")}
    if err:=auth.ValidateTelegramChannelOwner(target,&moved);err!=nil{t.Fatal("current owner denied")}
}
