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

type profileSnapshotRepo struct {
	repository.UserRepository
	beforeProfile func()
	beforeEmail func()
}

func (r *profileSnapshotRepo) UpdateProfileIfCurrent(id uint, version uint64, nickname, locale *string, at time.Time) (bool, error) {
	if r.beforeProfile != nil { r.beforeProfile() }
	return r.UserRepository.UpdateProfileIfCurrent(id, version, nickname, locale, at)
}
func (r *profileSnapshotRepo) ChangeEmailIfCurrent(id uint, version uint64, oldEmail, newEmail string, at time.Time) (bool, error) {
	if r.beforeEmail != nil { r.beforeEmail() }
	return r.UserRepository.ChangeEmailIfCurrent(id, version, oldEmail, newEmail, at)
}

func TestProfileUpdatePreservesIndependentFields(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "profile-race@example.invalid", "synthetic-password")
	auth.userRepo = &profileSnapshotRepo{UserRepository: repo, beforeProfile: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{"locale": "en-US", "total_spent": "19.50"}).Error; err != nil { t.Fatal(err) }
	}}
	name := "  new display name  "
	current, err := auth.UpdateProfile(user.ID, &name, nil)
	if err != nil || current == nil || current.DisplayName != "new display name" || current.Locale != "en-US" || !current.TotalSpent.Decimal.Equal(decimal.RequireFromString("19.50")) {
		t.Fatal("partial profile update restored stale account fields")
	}
}

func TestProfileUpdateRejectsConcurrentRevocation(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "profile-revoke@example.invalid", "synthetic-password")
	auth.userRepo = &profileSnapshotRepo{UserRepository: repo, beforeProfile: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{"status": constants.UserStatusDisabled, "token_version": gorm.Expr("token_version + 1")}).Error; err != nil { t.Fatal(err) }
	}}
	name := "not committed"
	if current, err := auth.UpdateProfile(user.ID, &name, nil); current != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("revoked profile update must fail")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.Status != constants.UserStatusDisabled || current.TokenVersion != user.TokenVersion+1 || current.DisplayName != user.DisplayName {
		t.Fatal("profile update restored revoked account")
	}
}

func TestEmailChangeRejectsConcurrentVerifiedAddressReplacement(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "email-old@example.invalid", "synthetic-password")
	newEmail := "email-proposed@example.invalid"
	now := time.Now()
	for _, r := range []models.EmailVerifyCode{
		{Email: user.Email, Purpose: constants.VerifyPurposeChangeEmailOld, Code: "synthetic-old", CreatedAt: now, SentAt: now, ExpiresAt: now.Add(time.Minute)},
		{Email: newEmail, Purpose: constants.VerifyPurposeChangeEmailNew, Code: "synthetic-new", CreatedAt: now, SentAt: now, ExpiresAt: now.Add(time.Minute)},
	} {
		if err := db.Create(&r).Error; err != nil { t.Fatal(err) }
	}
	auth.userRepo = &profileSnapshotRepo{UserRepository: repo, beforeEmail: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("email", "email-newer@example.invalid").Error; err != nil { t.Fatal(err) }
	}}
	if current, err := auth.ChangeEmail(user.ID, newEmail, "synthetic-old", "synthetic-new"); current != nil || !errors.Is(err, ErrEmailChangeInvalid) {
		t.Fatal("stale verified email change must fail")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.Email != "email-newer@example.invalid" {
		t.Fatal("older email change replaced the current address")
	}
}

func TestVirtualEmailNormalizationCannotOverwriteBoundEmail(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "telegram_987@login.local", "synthetic-password")
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("email", "bound@example.invalid").Error; err != nil { t.Fatal(err) }
	if err := auth.ensureTelegramVirtualEmailState(user); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("obsolete placeholder state must not be normalized")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.Email != "bound@example.invalid" || current.EmailVerifiedAt == nil || current.PasswordSetupRequired {
		t.Fatal("placeholder normalization restored obsolete state")
	}
}
