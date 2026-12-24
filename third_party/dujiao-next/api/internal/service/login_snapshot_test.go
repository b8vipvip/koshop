package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"gorm.io/gorm"
)

type loginRevokingUserRepo struct {
	repository.UserRepository
	db *gorm.DB
}

func (r loginRevokingUserRepo) RecordLoginIfCurrent(id uint, version uint64, enabled bool, at time.Time) (bool, error) {
	if err := r.db.Model(&models.User{}).Where("id = ?", id).Updates(map[string]interface{}{
		"status": constants.UserStatusDisabled, "token_version": gorm.Expr("token_version + 1"),
	}).Error; err != nil {
		return false, err
	}
	return r.UserRepository.RecordLoginIfCurrent(id, version, enabled, at)
}

func TestPasswordLoginRejectsRevokedSnapshotWithoutOverwritingUser(t *testing.T) {
	auth, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "revoked-snapshot@example.com", "synthetic-password")
	auth.userRepo = loginRevokingUserRepo{repo, db}
	result, err := auth.LoginStep1(user.Email, "synthetic-password", false)
	if result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("concurrent revocation must reject login")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.Status != constants.UserStatusDisabled || current.TokenVersion != user.TokenVersion+1 || current.LastLoginAt != nil {
		t.Fatal("login restored revoked state or wrote a login timestamp")
	}
}

type loginRevokingAdminRepo struct {
	repository.AdminRepository
	db *gorm.DB
}

func (r loginRevokingAdminRepo) RecordLoginIfCurrent(id uint, version uint64, enabled bool, at time.Time) (bool, error) {
	if err := r.db.Model(&models.Admin{}).Where("id = ?", id).Updates(map[string]interface{}{
		"is_super": false, "token_version": gorm.Expr("token_version + 1"),
	}).Error; err != nil {
		return false, err
	}
	return r.AdminRepository.RecordLoginIfCurrent(id, version, enabled, at)
}

func TestAdminLoginRejectsRevokedSnapshotWithoutRestoringPrivileges(t *testing.T) {
	_, _, _, db := newUser2FATestServices(t)
	if err := db.AutoMigrate(&models.Admin{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewAdminRepository(db)
	auth := NewAuthService(&config.Config{JWT: config.JWTConfig{SecretKey: "synthetic-admin-secret", ExpireHours: 1}}, loginRevokingAdminRepo{repo, db})
	hash, err := auth.HashPassword("synthetic-password")
	if err != nil {
		t.Fatal(err)
	}
	admin := &models.Admin{Username: "synthetic-admin", PasswordHash: hash, IsSuper: true}
	if err := repo.Create(admin); err != nil {
		t.Fatal(err)
	}
	result, err := auth.Login(admin.Username, "synthetic-password")
	if result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("concurrent revocation must reject admin login")
	}
	current, err := repo.GetByID(admin.ID)
	if err != nil || current == nil || current.IsSuper || current.TokenVersion != admin.TokenVersion+1 || current.LastLoginAt != nil {
		t.Fatal("login restored revoked admin state")
	}
}

func TestRecordLoginPreservesIndependentUserFieldsAndMonotonicTime(t *testing.T) {
	_, _, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "login-monotonic@example.com", "synthetic-password")
	now := time.Now().UTC().Truncate(time.Second)
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("display_name", "new display name").Error; err != nil {
		t.Fatal(err)
	}
	for _, at := range []time.Time{now, now.Add(-time.Minute)} {
		if ok, err := repo.RecordLoginIfCurrent(user.ID, user.TokenVersion, false, at); err != nil || !ok {
			t.Fatalf("current snapshot not accepted: %v", err)
		}
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.DisplayName != "new display name" || current.LastLoginAt == nil || !current.LastLoginAt.Equal(now) {
		t.Fatal("login timestamp regressed or unrelated field was overwritten")
	}
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("totp_enabled_at", now).Error; err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.RecordLoginIfCurrent(user.ID, user.TokenVersion, false, now.Add(time.Minute)); err != nil || ok {
		t.Fatal("old non-TOTP snapshot must not complete after enable")
	}
}
