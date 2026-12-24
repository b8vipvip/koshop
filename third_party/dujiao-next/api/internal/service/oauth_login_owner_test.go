package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
)

type oauthOwnerRaceRepo struct {
	repository.UserOAuthIdentityRepository
	checks int
	beforeFinal func()
}
func (r *oauthOwnerRaceRepo) IsCurrent(before *models.UserOAuthIdentity)(bool,error){
	r.checks++
	if r.checks==2 && r.beforeFinal!=nil{r.beforeFinal()}
	return r.UserOAuthIdentityRepository.IsCurrent(before)
}

func TestOAuthLoginCannotMintTokenFromMovedBinding(t *testing.T){
	auth,_,_,db:=newUser2FATestServices(t)
	previous:=&models.User{Email:"telegram_271828@login.local",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	target:=&models.User{Email:"oauth-target@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
	for _,u:=range []*models.User{previous,target}{if err:=db.Create(u).Error;err!=nil{t.Fatal(err)}}
	now:=time.Now().UTC().Truncate(time.Second)
	identity:=&models.UserOAuthIdentity{UserID:previous.ID,Provider:"telegram",ProviderUserID:"271828",Username:"synthetic",AuthAt:&now}
	repo:=repository.NewUserOAuthIdentityRepository(db)
	if err:=repo.Create(identity);err!=nil{t.Fatal(err)}
	auth.userOAuthIdentityRepo=&oauthOwnerRaceRepo{UserOAuthIdentityRepository:repo,beforeFinal:func(){
		next:=*identity;next.UserID=target.ID;next.UpdatedAt=time.Now()
		if ok,err:=repo.MoveIfCurrent(identity,&next,previous,target);err!=nil||!ok{t.Fatalf("synthetic move failed: %v",err)}
	}}
	result,err:=auth.loginWithVerifiedTelegram(&TelegramIdentityVerified{Provider:"telegram",ProviderUserID:"271828",Username:"synthetic",AuthAt:now})
	if result!=nil||!errors.Is(err,ErrUserOAuthIdentityExists){t.Fatal("retired OAuth binding received an access token or challenge")}
}
