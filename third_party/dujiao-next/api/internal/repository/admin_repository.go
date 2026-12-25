package repository

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
)

const ProtectedAdminUsername = "admin"

var ErrAdminIdentityProtected = errors.New("protected admin identity")
var ErrAdminDeleteSelf = errors.New("admin cannot delete self")
var ErrAdminDeleteLast = errors.New("last admin cannot be deleted")

// AdminAuthzPatch describes only fields explicitly changed by the operator.
type AdminAuthzPatch struct {
	Username *string
	IsSuper *bool
	PasswordHash *string
}

// AdminRepository 管理员数据访问接口
type AdminRepository interface {
	GetByUsername(username string) (*models.Admin, error)
	GetByID(id uint) (*models.Admin, error)
	GetAuthByID(id uint) (*models.Admin, error)
	List() ([]models.Admin, error)
	Count() (int64, error)
	Create(admin *models.Admin) error
	Update(admin *models.Admin) error
	UpdateAuthzFieldsIfCurrent(id uint, tokenVersion uint64, username string, isSuper bool, patch AdminAuthzPatch, at time.Time) (bool, error)
	RecordLoginIfCurrent(id uint, tokenVersion uint64, totpEnabled bool, at time.Time) (bool, error)
	Delete(id uint) error
	DeleteAuthzIfCurrent(operatorID, id uint, tokenVersion uint64, username string, isSuper bool) (bool, error)

	// TOTP 相关
	UpdateTOTPPending(adminID uint, encSecret string, expiresAt time.Time) error
	UpdateTOTPPendingIfCurrent(id uint, version uint64, previousSecret string, previousExpiry *time.Time, secret string, expiry *time.Time) (bool, error)
	UpdateTOTPEnabled(adminID uint, encSecret string, enabledAt time.Time, recoveryCodesJSON string) error
	UpdateTOTPEnabledIfCurrent(id uint, tokenVersion uint64, pendingSecret string, pendingExpiry, checkedAt time.Time, encSecret string, enabledAt time.Time, recoveryCodesJSON string) (bool, error)
	ReplaceRecoveryCodesIfCurrent(adminID uint, expectedJSON string, enabledAt time.Time, tokenVersion uint64, replacementJSON string) (bool, error)
	ClearTOTP(adminID uint) error
	ClearTOTPIfCurrent(id uint, version uint64, enabledAt time.Time, secret string) (bool,error)
	ResetTOTPByAdminIfCurrent(operatorID uint, operatorVersion uint64, before *models.Admin) (bool,error)

	// 密码重置（CLI 运维场景）
	UpdatePassword(adminID uint, passwordHash string) error
	UpdatePasswordIfCurrent(adminID uint, tokenVersion uint64, passwordHash string, at time.Time) (bool, error)
}

// GormAdminRepository GORM 实现
type GormAdminRepository struct {
	db *gorm.DB
}

// NewAdminRepository 创建管理员仓库
func NewAdminRepository(db *gorm.DB) *GormAdminRepository {
	return &GormAdminRepository{db: db}
}

// GetByUsername 根据用户名获取管理员
func (r *GormAdminRepository) GetByUsername(username string) (*models.Admin, error) {
	var admin models.Admin
	if err := r.db.Where("username = ?", username).First(&admin).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &admin, nil
}

// GetByID 根据 ID 获取管理员
func (r *GormAdminRepository) GetByID(id uint) (*models.Admin, error) {
	var admin models.Admin
	if err := r.db.First(&admin, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &admin, nil
}

// GetAuthByID reads only authorization fields from the authoritative row.
// This partial model must not be used for profile updates.
func (r *GormAdminRepository) GetAuthByID(id uint) (*models.Admin, error) {
	var row models.Admin
	err := r.db.Select("id", "username", "token_version", "token_invalid_before", "is_super").First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// List 获取管理员列表
func (r *GormAdminRepository) List() ([]models.Admin, error) {
	admins := make([]models.Admin, 0)
	err := r.db.
		Select("id", "username", "is_super", "last_login_at", "totp_enabled_at", "created_at").
		Order("id ASC").
		Find(&admins).Error
	if err != nil {
		return nil, err
	}
	return admins, nil
}

// Count 统计管理员数量
func (r *GormAdminRepository) Count() (int64, error) {
	var count int64
	if err := r.db.Model(&models.Admin{}).Count(&count).Error; err != nil {
		return 0, err
	}
	return count, nil
}

// Create 创建管理员
func (r *GormAdminRepository) Create(admin *models.Admin) error {
	return r.db.Create(admin).Error
}

// Update 更新管理员
func (r *GormAdminRepository) Update(admin *models.Admin) error {
	return r.db.Save(admin).Error
}

// Delete 删除管理员（软删除）
func (r *GormAdminRepository) Delete(id uint) error {
	if id == 0 {
		return nil
	}
	return r.db.Delete(&models.Admin{}, id).Error
}

// UpdateTOTPPending 写入待绑定 secret 与过期时间
func (r *GormAdminRepository) UpdateTOTPPending(adminID uint, encSecret string, expiresAt time.Time) error {
	if adminID == 0 {
		return errors.New("invalid admin id")
	}
	return r.db.Model(&models.Admin{}).Where("id = ?", adminID).Updates(map[string]interface{}{
		"totp_pending_secret":     encSecret,
		"totp_pending_expires_at": expiresAt,
	}).Error
}

// UpdateTOTPEnabled 完成绑定：迁移 pending → 正式 secret，写入恢复码，清空 pending
func (r *GormAdminRepository) UpdateTOTPEnabled(adminID uint, encSecret string, enabledAt time.Time, recoveryCodesJSON string) error {
	if adminID == 0 {
		return errors.New("invalid admin id")
	}
	return r.db.Model(&models.Admin{}).Where("id = ?", adminID).Updates(map[string]interface{}{
		"totp_secret":             encSecret,
		"totp_enabled_at":         enabledAt,
		"totp_pending_secret":     "",
		"totp_pending_expires_at": nil,
		"recovery_codes":          recoveryCodesJSON,
	}).Error
}

// ReplaceRecoveryCodesIfCurrent atomically replaces the exact recovery-code
// generation observed by the verifier; obsolete writes cannot resurrect codes.
func (r *GormAdminRepository) ReplaceRecoveryCodesIfCurrent(adminID uint, expectedJSON string, enabledAt time.Time, tokenVersion uint64, replacementJSON string) (bool, error) {
	if adminID == 0 || enabledAt.IsZero() {
		return false, errors.New("invalid admin recovery-code subject")
	}
	result := r.db.Model(&models.Admin{}).
		Where("id = ? AND totp_enabled_at = ? AND token_version = ? AND recovery_codes = ?", adminID, enabledAt, tokenVersion, expectedJSON).
		Update("recovery_codes", replacementJSON)
	return result.RowsAffected == 1, result.Error
}

// ClearTOTP 清空所有 TOTP 字段，TokenVersion++ 强制下线
func (r *GormAdminRepository) ClearTOTP(adminID uint) error {
	if adminID == 0 {
		return errors.New("invalid admin id")
	}
	now := time.Now()
	return r.db.Model(&models.Admin{}).Where("id = ?", adminID).Updates(map[string]interface{}{
		"totp_secret":             "",
		"totp_enabled_at":         nil,
		"totp_pending_secret":     "",
		"totp_pending_expires_at": nil,
		"recovery_codes":          "",
		"token_version":           gorm.Expr("token_version + 1"),
		"token_invalid_before":    now,
	}).Error
}

// UpdatePassword 更新管理员密码哈希，TokenVersion++ 强制旧 token 失效
// 用于 admin-tool CLI 重置密码（超管忘记密码恢复路径）。
func (r *GormAdminRepository) UpdatePassword(adminID uint, passwordHash string) error {
	if adminID == 0 {
		return errors.New("invalid admin id")
	}
	if passwordHash == "" {
		return errors.New("password hash is empty")
	}
	now := time.Now()
	return r.db.Model(&models.Admin{}).Where("id = ?", adminID).Updates(map[string]interface{}{
		"password_hash":        passwordHash,
		"token_version":        gorm.Expr("token_version + 1"),
		"token_invalid_before": now,
	}).Error
}

// RecordLoginIfCurrent records only the login timestamp; a concurrent credential
// revocation, deletion, disable, or second-factor change invalidates the snapshot.
func (r *GormAdminRepository) RecordLoginIfCurrent(id uint, tokenVersion uint64, totpEnabled bool, at time.Time) (bool, error) {
	if id == 0 || at.IsZero() {
		return false, errors.New("invalid login snapshot")
	}
	q := r.db.Model(&models.Admin{}).Where("id = ? AND token_version = ?", id, tokenVersion)
	if totpEnabled {
		q = q.Where("totp_enabled_at IS NOT NULL")
	} else {
		q = q.Where("totp_enabled_at IS NULL")
	}
	result := q.UpdateColumn("last_login_at", gorm.Expr("CASE WHEN last_login_at IS NULL OR last_login_at < ? THEN ? ELSE last_login_at END", at, at))
	return result.RowsAffected == 1, result.Error
}

// UpdatePasswordIfCurrent rotates only credentials from the verified version,
// preserving concurrent unrelated administration and security state.
func (r *GormAdminRepository) UpdatePasswordIfCurrent(adminID uint, tokenVersion uint64, passwordHash string, at time.Time) (bool, error) {
	if adminID == 0 || passwordHash == "" || at.IsZero() {
		return false, errors.New("invalid password snapshot")
	}
	result := r.db.Model(&models.Admin{}).
		Where("id = ? AND token_version = ?", adminID, tokenVersion).
		Updates(map[string]interface{}{
			"password_hash": passwordHash,
			"token_version": gorm.Expr("token_version + 1"),
			"token_invalid_before": gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END", at, at),
		})
	return result.RowsAffected == 1, result.Error
}

// UpdateAuthzFieldsIfCurrent applies an explicit amendment without restoring
// stale role, credential or 2FA state. The protected identity cannot be renamed
// away to bypass its existing protection, or demoted.
func (r *GormAdminRepository) UpdateAuthzFieldsIfCurrent(id uint, tokenVersion uint64, username string, isSuper bool, patch AdminAuthzPatch, at time.Time) (bool, error) {
	if id == 0 || username == "" || at.IsZero() { return false, errors.New("invalid admin update snapshot") }
	nextUsername, nextSuper := username, isSuper
	fields := map[string]interface{}{}
	if patch.Username != nil {
		nextUsername = strings.TrimSpace(*patch.Username)
		if nextUsername == "" { return false, errors.New("invalid admin username") }
		fields["username"] = nextUsername
	}
	if patch.IsSuper != nil {
		nextSuper = *patch.IsSuper
		fields["is_super"] = nextSuper
	}
	if strings.EqualFold(strings.TrimSpace(username), ProtectedAdminUsername) && !strings.EqualFold(nextUsername, ProtectedAdminUsername) {
		return false, ErrAdminIdentityProtected
	}
	if strings.EqualFold(nextUsername, ProtectedAdminUsername) && !nextSuper {
		return false, ErrAdminIdentityProtected
	}
	if patch.PasswordHash != nil {
		if *patch.PasswordHash == "" { return false, errors.New("invalid password hash") }
		fields["password_hash"] = *patch.PasswordHash
		fields["token_version"] = gorm.Expr("token_version + 1")
		fields["token_invalid_before"] = gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END", at, at)
	}
	if len(fields) == 0 { return false, errors.New("empty admin update") }
	result := r.db.Model(&models.Admin{}).Where("id = ? AND token_version = ? AND username = ? AND is_super = ?", id, tokenVersion, username, isSuper).Updates(fields)
	return result.RowsAffected == 1, result.Error
}

// DeleteAuthzIfCurrent serializes the last-account predicate and the guarded
// soft delete. A protected, renamed, revoked or replaced target cannot be
// deleted from an older administration snapshot.
func (r *GormAdminRepository) DeleteAuthzIfCurrent(operatorID, id uint, tokenVersion uint64, username string, isSuper bool) (bool, error) {
	if operatorID == 0 || id == 0 || username == "" { return false, errors.New("invalid admin delete snapshot") }
	if operatorID == id { return false, ErrAdminDeleteSelf }
	if strings.EqualFold(strings.TrimSpace(username), ProtectedAdminUsername) { return false, ErrAdminIdentityProtected }
	deleted := false
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&models.Admin{}).Count(&count).Error; err != nil { return err }
		if count <= 1 { return ErrAdminDeleteLast }
		result := tx.Where("id = ? AND token_version = ? AND username = ? AND is_super = ? AND LOWER(TRIM(username)) <> ?", id, tokenVersion, username, isSuper, ProtectedAdminUsername).Delete(&models.Admin{})
		if result.Error != nil { return result.Error }
		deleted = result.RowsAffected == 1
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil { return false, err }
	return deleted, nil
}

// UpdateTOTPEnabledIfCurrent consumes exactly the pending setup and account
// generation verified by the request; a concurrent reset or replacement wins.
func (r *GormAdminRepository) UpdateTOTPEnabledIfCurrent(id uint, tokenVersion uint64, pendingSecret string, pendingExpiry, checkedAt time.Time, encSecret string, enabledAt time.Time, recoveryCodesJSON string) (bool, error) {
	if id == 0 || pendingSecret == "" || encSecret == "" || checkedAt.IsZero() || !pendingExpiry.After(checkedAt) {
		return false, nil
	}
	q := r.db.Model(&models.Admin{}).Where("id = ? AND token_version = ? AND totp_enabled_at IS NULL AND totp_pending_secret = ? AND totp_pending_expires_at = ? AND totp_pending_expires_at > ?", id, tokenVersion, pendingSecret, pendingExpiry, checkedAt)
	result := q.Updates(map[string]interface{}{
		"totp_secret": encSecret, "totp_enabled_at": enabledAt,
		"totp_pending_secret": "", "totp_pending_expires_at": nil,
		"recovery_codes": recoveryCodesJSON,
	})
	return result.RowsAffected == 1, result.Error
}

// UpdateTOTPPendingIfCurrent replaces or retires only the exact pending
// setup generation observed by an authenticated, still current request.
func (r *GormAdminRepository) UpdateTOTPPendingIfCurrent(id uint, version uint64, previousSecret string, previousExpiry *time.Time, secret string, expiry *time.Time) (bool,error) {
    if id == 0 { return false,errors.New("invalid pending setup snapshot") }
    q:=r.db.Model(&models.Admin{}).Where("id = ? AND token_version = ? AND totp_enabled_at IS NULL AND COALESCE(totp_pending_secret,'') = ?",id,version,previousSecret)
    if previousExpiry == nil { q=q.Where("totp_pending_expires_at IS NULL") } else { q=q.Where("totp_pending_expires_at = ?",*previousExpiry) }
    result:=q.Updates(map[string]interface{}{"totp_pending_secret":secret,"totp_pending_expires_at":expiry})
    return result.RowsAffected==1,result.Error
}

// ClearTOTPIfCurrent is the self-service disable boundary. A valid code from
// an old enrollment must never clear a replacement enrollment.
func (r *GormAdminRepository) ClearTOTPIfCurrent(id uint,version uint64,enabledAt time.Time,secret string)(bool,error){
    if id==0||enabledAt.IsZero()||secret==""{return false,errors.New("invalid active TOTP snapshot")}
    now:=time.Now()
    q:=r.db.Model(&models.Admin{}).Where("id = ? AND token_version = ? AND totp_enabled_at = ? AND totp_secret = ?",id,version,enabledAt,secret)
    result:=q.Updates(map[string]interface{}{
        "totp_secret":"","totp_enabled_at":nil,"totp_pending_secret":"","totp_pending_expires_at":nil,"recovery_codes":"",
        "token_version":gorm.Expr("token_version + 1"),
        "token_invalid_before":gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END",now,now),
    })
    return result.RowsAffected==1,result.Error
}
