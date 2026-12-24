package service

import (
	"errors"
	"testing"

	"github.com/dujiao-next/internal/models"
	"golang.org/x/crypto/bcrypt"
)

func TestTelegramPasswordSetupRemainsOneTimeAfterSettingPassword(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "telegram_18273@login.local", "synthetic-generated-password")
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{
		"password_setup_required": true, "email_verified_at": nil,
	}).Error; err != nil { t.Fatal(err) }
	if err := auth.ChangePassword(user.ID, "", "synthetic-first-password"); err != nil { t.Fatal(err) }
	current, err := auth.GetUserByID(user.ID)
	if err != nil || current == nil || current.PasswordSetupRequired {
		t.Fatal("completed setup flag was reopened by placeholder address")
	}
	mode, err := auth.ResolvePasswordChangeMode(current)
	if err != nil || mode != PasswordChangeModeChangeWithOld {
		t.Fatal("already configured password must require old password")
	}
	if err := auth.ChangePassword(user.ID, "", "synthetic-second-password"); !errors.Is(err, ErrInvalidPassword) {
		t.Fatal("completed one-time setup must not accept a second change without old password")
	}
	current, err = repo.GetByID(user.ID)
	if err != nil || current == nil || current.PasswordSetupRequired || bcrypt.CompareHashAndPassword([]byte(current.PasswordHash), []byte("synthetic-first-password")) != nil {
		t.Fatal("second unverified change modified credentials")
	}
}

func TestLegacyPlaceholderNormalizationDoesNotCreatePasswordSetupPermission(t *testing.T) {
	auth, _, repo, _ := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "telegram_18274@login.local", "synthetic-existing-password")
	current, err := auth.GetUserByID(user.ID)
	if err != nil || current == nil || current.EmailVerifiedAt != nil || current.PasswordSetupRequired {
		t.Fatal("legacy placeholder normalization invented password setup permission")
	}
	mode, err := auth.ResolvePasswordChangeMode(current)
	if err != nil || mode != PasswordChangeModeChangeWithOld { t.Fatal("legacy account must use old password or verified email recovery") }
}
