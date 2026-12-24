package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/shopspring/decimal"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

type passwordSnapshotRepo struct {
	repository.UserRepository
	beforeUpdate func()
}

func (r *passwordSnapshotRepo) UpdatePasswordIfCurrent(id uint, version uint64, email, hash string, at time.Time) (bool, error) {
	if r.beforeUpdate != nil {
		fn := r.beforeUpdate
		r.beforeUpdate = nil
		fn()
	}
	return r.UserRepository.UpdatePasswordIfCurrent(id, version, email, hash, at)
}

func TestUserPasswordChangePreservesIndependentAccountFields(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "password-fields@example.invalid", "synthetic-old-password")
	auth.userRepo = &passwordSnapshotRepo{UserRepository: repo, beforeUpdate: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{
			"total_spent": "45.25", "display_name": "current name",
		}).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := auth.ChangePassword(user.ID, "synthetic-old-password", "synthetic-new-password"); err != nil {
		t.Fatal(err)
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.TokenVersion != user.TokenVersion+1 || current.DisplayName != "current name" || !current.TotalSpent.Decimal.Equal(decimal.RequireFromString("45.25")) || bcrypt.CompareHashAndPassword([]byte(current.PasswordHash), []byte("synthetic-new-password")) != nil {
		t.Fatal("password change overwrote an unrelated field or did not rotate credentials")
	}
}

func TestUserPasswordChangeRejectsConcurrentRevocation(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "password-revocation@example.invalid", "synthetic-old-password")
	auth.userRepo = &passwordSnapshotRepo{UserRepository: repo, beforeUpdate: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{
			"token_version": gorm.Expr("token_version + 1"), "status": "disabled",
		}).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := auth.ChangePassword(user.ID, "synthetic-old-password", "synthetic-new-password"); !errors.Is(err, ErrInvalidPassword) {
		t.Fatal("expected stale password change to fail")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.TokenVersion != user.TokenVersion+1 || current.Status != "disabled" || current.PasswordHash != user.PasswordHash {
		t.Fatal("stale password change restored revoked data")
	}
}

func TestPasswordUpdateRejectsRetiredEmailSnapshot(t *testing.T) {
	_, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "old-email@example.invalid", "synthetic-old-password")
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("email", "new-email@example.invalid").Error; err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.UpdatePasswordIfCurrent(user.ID, user.TokenVersion, user.Email, "synthetic-unused-hash", time.Now()); err != nil || ok {
		t.Fatal("a reset verified for the retired email must not rotate credentials")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.Email != "new-email@example.invalid" || current.PasswordHash != user.PasswordHash {
		t.Fatal("retired email reset changed current account")
	}
}
