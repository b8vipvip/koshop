package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/pquerna/otp/totp"
	"gorm.io/gorm"
)

type enrollmentUserRepo struct {
	repository.UserRepository
	beforeEnable func()
}
func (r *enrollmentUserRepo) UpdateTOTPEnabledIfCurrent(id uint, version uint64, pending string, expiry, checkedAt time.Time, secret string, enabledAt time.Time, codes string) (bool, error) {
	if r.beforeEnable != nil { r.beforeEnable() }
	return r.UserRepository.UpdateTOTPEnabledIfCurrent(id, version, pending, expiry, checkedAt, secret, enabledAt, codes)
}

func TestUserEnrollmentRejectsReplacedPendingSetup(t *testing.T) {
	svc, repo, db := newUserTOTPTestService(t)
	user := createUserTOTPTestUser(t, repo, "pending-replace@example.invalid")
	setup, err := svc.Setup(user.ID)
	if err != nil { t.Fatal(err) }
	code, err := totp.GenerateCode(setup.Secret, time.Now())
	if err != nil { t.Fatal(err) }
	svc.userRepo = &enrollmentUserRepo{UserRepository: repo, beforeEnable: func(){
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("totp_pending_secret", "synthetic-replacement").Error; err != nil { t.Fatal(err) }
	}}
	if result, err := svc.Enable(user.ID, user.TokenVersion, code); result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("retired setup must not enable TOTP")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.TOTPEnabledAt != nil || current.TOTPPendingSecret != "synthetic-replacement" {
		t.Fatal("old enrollment overwrote replacement setup")
	}
}

func TestUserEnrollmentRejectsVersionRevokedBeforeVerification(t *testing.T) {
	svc, repo, db := newUserTOTPTestService(t)
	user := createUserTOTPTestUser(t, repo, "pending-revoke@example.invalid")
	setup, err := svc.Setup(user.ID)
	if err != nil { t.Fatal(err) }
	code, err := totp.GenerateCode(setup.Secret, time.Now())
	if err != nil { t.Fatal(err) }
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).UpdateColumn("token_version", gorm.Expr("token_version + 1")).Error; err != nil { t.Fatal(err) }
	if result, err := svc.Enable(user.ID, user.TokenVersion, code); result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("revoked authenticated request must not enroll")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.TOTPEnabledAt != nil { t.Fatal("retired request enrolled TOTP") }
}

type enrollmentAdminRepo struct {
	repository.AdminRepository
	beforeEnable func()
}
func (r *enrollmentAdminRepo) UpdateTOTPEnabledIfCurrent(id uint, version uint64, pending string, expiry, checkedAt time.Time, secret string, enabledAt time.Time, codes string) (bool, error) {
	if r.beforeEnable != nil { r.beforeEnable() }
	return r.AdminRepository.UpdateTOTPEnabledIfCurrent(id, version, pending, expiry, checkedAt, secret, enabledAt, codes)
}
func TestAdminEnrollmentRejectsConcurrentRevocation(t *testing.T) {
	svc, repo, db := newTOTPTestService(t)
	admin := createTOTPTestAdmin(t, repo, "admin-enrollment-revoke")
	setup, err := svc.Setup(admin.ID)
	if err != nil { t.Fatal(err) }
	code, err := totp.GenerateCode(setup.Secret, time.Now())
	if err != nil { t.Fatal(err) }
	svc.adminRepo = &enrollmentAdminRepo{AdminRepository: repo, beforeEnable: func(){
		if err := db.Model(&models.Admin{}).Where("id = ?", admin.ID).UpdateColumn("token_version", gorm.Expr("token_version + 1")).Error; err != nil { t.Fatal(err) }
	}}
	if result, err := svc.Enable(admin.ID, admin.TokenVersion, code); result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("retired admin enrollment must not succeed")
	}
	current, err := repo.GetByID(admin.ID)
	if err != nil || current == nil || current.TOTPEnabledAt != nil { t.Fatal("retired admin request enrolled TOTP") }
}
