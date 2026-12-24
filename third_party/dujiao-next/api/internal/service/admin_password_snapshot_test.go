package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"gorm.io/gorm"
)

type adminPasswordSnapshotRepo struct {
	repository.AdminRepository
	beforeUpdate func()
}

func (r *adminPasswordSnapshotRepo) UpdatePasswordIfCurrent(id uint, version uint64, hash string, at time.Time) (bool, error) {
	if r.beforeUpdate != nil {
		fn := r.beforeUpdate
		r.beforeUpdate = nil
		fn()
	}
	return r.AdminRepository.UpdatePasswordIfCurrent(id, version, hash, at)
}

func TestAdminPasswordChangeDoesNotRestoreConcurrentRole(t *testing.T) {
	_, repo, db := newTOTPTestService(t)
	auth := NewAuthService(&config.Config{}, repo)
	hash, err := auth.HashPassword("synthetic-old-password")
	if err != nil {
		t.Fatal(err)
	}
	admin := &models.Admin{Username: "role-change-test", PasswordHash: hash, IsSuper: true}
	if err := repo.Create(admin); err != nil {
		t.Fatal(err)
	}
	auth.adminRepo = &adminPasswordSnapshotRepo{AdminRepository: repo, beforeUpdate: func() {
		if err := db.Model(&models.Admin{}).Where("id = ?", admin.ID).Update("is_super", false).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := auth.ChangePassword(admin.ID, "synthetic-old-password", "synthetic-new-password"); err != nil {
		t.Fatal(err)
	}
	current, err := repo.GetByID(admin.ID)
	if err != nil || current == nil || current.IsSuper || current.TokenVersion != admin.TokenVersion+1 || auth.VerifyPassword(current.PasswordHash, "synthetic-new-password") != nil {
		t.Fatal("password change restored obsolete privilege or failed to rotate credentials")
	}
}

func TestAdminPasswordChangeRejectsConcurrentCredentialRevocation(t *testing.T) {
	_, repo, db := newTOTPTestService(t)
	auth := NewAuthService(&config.Config{}, repo)
	hash, err := auth.HashPassword("synthetic-old-password")
	if err != nil {
		t.Fatal(err)
	}
	admin := &models.Admin{Username: "credential-change-test", PasswordHash: hash, IsSuper: true}
	if err := repo.Create(admin); err != nil {
		t.Fatal(err)
	}
	auth.adminRepo = &adminPasswordSnapshotRepo{AdminRepository: repo, beforeUpdate: func() {
		if err := db.Model(&models.Admin{}).Where("id = ?", admin.ID).Updates(map[string]interface{}{
			"token_version": gorm.Expr("token_version + 1"), "is_super": false,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := auth.ChangePassword(admin.ID, "synthetic-old-password", "synthetic-new-password"); !errors.Is(err, ErrInvalidPassword) {
		t.Fatal("expected concurrent revocation to reject stale password change")
	}
	current, err := repo.GetByID(admin.ID)
	if err != nil || current == nil || current.IsSuper || current.PasswordHash != hash || current.TokenVersion != admin.TokenVersion+1 {
		t.Fatal("stale change mutated revoked account")
	}
}
