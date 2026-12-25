package repository

import (
	"errors"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

// AdminUserPatch describes the operator's explicit edits, not a full user row.
type AdminUserPatch struct {
	Email *string
	DisplayName *string
	PasswordHash *string
	Locale *string
	Status *string
	AdminNote *string
	EmailVerified *bool
}

// UserRepository 用户数据访问接口
type UserRepository interface {
	GetByEmail(email string) (*models.User, error)
	GetByID(id uint) (*models.User, error)
	GetAuthByID(id uint) (*models.User, error)
	ListByIDs(ids []uint) ([]models.User, error)
	Create(user *models.User) error
	Update(user *models.User) error
	UpdateAdminUserIfCurrent(id uint, version uint64, email, status string, patch AdminUserPatch, at time.Time) (bool, error)
	RecordLoginIfCurrent(id uint, tokenVersion uint64, totpEnabled bool, at time.Time) (bool, error)
	UpdatePasswordIfCurrent(id uint, tokenVersion uint64, email, passwordHash string, at time.Time) (bool, error)
	UpdateProfileIfCurrent(id uint, tokenVersion uint64, nickname, locale *string, at time.Time) (bool, error)
	ChangeEmailIfCurrent(id uint, tokenVersion uint64, oldEmail, newEmail string, at time.Time) (bool, error)
	NormalizeVirtualEmailIfCurrent(id uint, tokenVersion uint64, email string, at time.Time) (bool, error)
	IncrementTotalRecharged(userID uint, amount decimal.Decimal) error
	IncrementTotalSpent(userID uint, amount decimal.Decimal) error
	UpdateMemberLevelIfCurrent(userID, currentLevelID, nextLevelID uint) (int64, error)
	List(filter UserListFilter) ([]models.User, int64, error)
	BatchUpdateStatus(userIDs []uint, status string) error
	AssignDefaultMemberLevel(defaultLevelID uint) (int64, error)

	// TOTP 相关
	UpdateTOTPPending(userID uint, encSecret string, expiresAt time.Time) error
	UpdateTOTPPendingIfCurrent(id uint, version uint64, previousSecret string, previousExpiry *time.Time, secret string, expiry *time.Time) (bool, error)
	UpdateTOTPEnabled(userID uint, encSecret string, enabledAt time.Time, recoveryCodesJSON string) error
	UpdateTOTPEnabledIfCurrent(id uint, tokenVersion uint64, pendingSecret string, pendingExpiry, checkedAt time.Time, encSecret string, enabledAt time.Time, recoveryCodesJSON string) (bool, error)
	ReplaceRecoveryCodesIfCurrent(userID uint, expectedJSON string, enabledAt time.Time, tokenVersion uint64, replacementJSON string) (bool, error)
	ClearTOTP(userID uint) error
	ClearTOTPIfCurrent(id uint, version uint64, enabledAt time.Time, secret string) (bool,error)
	ResetTOTPByAdminIfCurrent(operatorID uint, operatorVersion uint64, before *models.User) (bool,error)
}

// GormUserRepository GORM 实现
type GormUserRepository struct {
	db *gorm.DB
}

// NewUserRepository 创建用户仓库
func NewUserRepository(db *gorm.DB) *GormUserRepository {
	return &GormUserRepository{db: db}
}

// GetByEmail 根据邮箱获取用户
func (r *GormUserRepository) GetByEmail(email string) (*models.User, error) {
	var user models.User
	if err := r.db.Where("email = ?", email).First(&user).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &user, nil
}

// GetByID 根据 ID 获取用户
func (r *GormUserRepository) GetByID(id uint) (*models.User, error) {
	var user models.User
	if err := r.db.First(&user, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &user, nil
}

// GetAuthByID reads only authorization fields from the authoritative row.
// This partial model must not be used for profile updates.
func (r *GormUserRepository) GetAuthByID(id uint) (*models.User, error) {
	var row models.User
	err := r.db.Select("id", "email", "status", "token_version", "token_invalid_before").First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// ListByIDs 批量获取用户
func (r *GormUserRepository) ListByIDs(ids []uint) ([]models.User, error) {
	if len(ids) == 0 {
		return []models.User{}, nil
	}
	var users []models.User
	if err := r.db.Where("id IN ?", ids).Find(&users).Error; err != nil {
		return nil, err
	}
	return users, nil
}

// Create 创建用户
func (r *GormUserRepository) Create(user *models.User) error {
	return r.db.Create(user).Error
}

// Update 更新用户
func (r *GormUserRepository) Update(user *models.User) error {
	return r.db.Save(user).Error
}

// IncrementTotalRecharged 原子累加用户累计充值金额。
func (r *GormUserRepository) IncrementTotalRecharged(userID uint, amount decimal.Decimal) error {
	return r.incrementMoneyColumn(userID, "total_recharged", amount)
}

// IncrementTotalSpent 原子累加用户累计消费金额。
func (r *GormUserRepository) IncrementTotalSpent(userID uint, amount decimal.Decimal) error {
	return r.incrementMoneyColumn(userID, "total_spent", amount)
}

func (r *GormUserRepository) incrementMoneyColumn(userID uint, column string, amount decimal.Decimal) error {
	if userID == 0 {
		return nil
	}
	amount = amount.Round(2)
	if amount.LessThanOrEqual(decimal.Zero) {
		return nil
	}
	return r.db.Model(&models.User{}).
		Where("id = ?", userID).
		Updates(map[string]interface{}{
			column:       gorm.Expr(column+" + ?", models.NewMoneyFromDecimal(amount)),
			"updated_at": time.Now(),
		}).Error
}

// UpdateMemberLevelIfCurrent 仅在用户当前等级未被其他流程改变时更新会员等级。
func (r *GormUserRepository) UpdateMemberLevelIfCurrent(userID, currentLevelID, nextLevelID uint) (int64, error) {
	if userID == 0 || currentLevelID == nextLevelID {
		return 0, nil
	}
	result := r.db.Model(&models.User{}).
		Where("id = ? AND member_level_id = ?", userID, currentLevelID).
		Updates(map[string]interface{}{
			"member_level_id": nextLevelID,
			"updated_at":      time.Now(),
		})
	return result.RowsAffected, result.Error
}

// List 用户列表
func (r *GormUserRepository) List(filter UserListFilter) ([]models.User, int64, error) {
	query := r.db.Model(&models.User{})

	if filter.UserID != 0 {
		query = query.Where("users.id = ?", filter.UserID)
	}
	if filter.Keyword != "" {
		like := "%" + filter.Keyword + "%"
		query = query.Where(
			"email LIKE ? OR display_name LIKE ? OR EXISTS ("+
				"SELECT 1 FROM user_oauth_identities "+
				"WHERE user_oauth_identities.user_id = users.id "+
				"AND ("+
				"user_oauth_identities.provider LIKE ? OR "+
				"user_oauth_identities.provider_user_id LIKE ? OR "+
				"user_oauth_identities.username LIKE ?"+
				")"+
				")",
			like, like, like, like, like,
		)
	}
	if filter.Status != "" {
		query = query.Where("status = ?", filter.Status)
	}
	if filter.CreatedFrom != nil {
		query = query.Where("created_at >= ?", *filter.CreatedFrom)
	}
	if filter.CreatedTo != nil {
		query = query.Where("created_at <= ?", *filter.CreatedTo)
	}
	if filter.LastLoginFrom != nil {
		query = query.Where("last_login_at >= ?", *filter.LastLoginFrom)
	}
	if filter.LastLoginTo != nil {
		query = query.Where("last_login_at <= ?", *filter.LastLoginTo)
	}

	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	query = applyPagination(query, filter.Page, filter.PageSize)
	query = applyUserSort(query, filter.SortBy, filter.SortOrder)

	var users []models.User
	if err := query.Find(&users).Error; err != nil {
		return nil, 0, err
	}
	return users, total, nil
}

// applyUserSort 按白名单字段排序，并追加 users.id DESC 作为二级排序保证分页稳定；
// 非法字段回退默认 id DESC。
func applyUserSort(query *gorm.DB, sortBy, sortOrder string) *gorm.DB {
	dir := "DESC"
	if strings.EqualFold(strings.TrimSpace(sortOrder), "asc") {
		dir = "ASC"
	}
	switch strings.TrimSpace(sortBy) {
	case "created_at":
		return query.Order("users.created_at " + dir).Order("users.id DESC")
	case "last_login_at":
		// (last_login_at IS NULL) 让从未登录的用户始终垫底，跨 SQLite/PostgreSQL 行为一致
		return query.Order("users.last_login_at IS NULL").Order("users.last_login_at " + dir).Order("users.id DESC")
	case "wallet_balance":
		// 钱包余额在 wallet_accounts 表，LEFT JOIN + COALESCE(0) 让无账户用户按余额 0 处理
		return query.
			Joins("LEFT JOIN wallet_accounts ON wallet_accounts.user_id = users.id").
			Select("users.*").
			Order("COALESCE(wallet_accounts.balance, 0) " + dir).
			Order("users.id DESC")
	default:
		return query.Order("users.id DESC")
	}
}

// BatchUpdateStatus 批量更新用户状态
func (r *GormUserRepository) BatchUpdateStatus(userIDs []uint, status string) error {
	if len(userIDs) == 0 {
		return nil
	}
	now := time.Now()
	updates := map[string]interface{}{
		"status":     status,
		"updated_at": now,
	}
	if strings.ToLower(strings.TrimSpace(status)) == constants.UserStatusDisabled {
		updates["token_invalid_before"] = now
		updates["token_version"] = gorm.Expr("token_version + 1")
	}
	return r.db.Model(&models.User{}).Where("id IN ?", userIDs).Updates(updates).Error
}

// AssignDefaultMemberLevel 为所有未分配等级(member_level_id=0)的用户批量分配默认等级
func (r *GormUserRepository) AssignDefaultMemberLevel(defaultLevelID uint) (int64, error) {
	if defaultLevelID == 0 {
		return 0, nil
	}
	result := r.db.Model(&models.User{}).
		Where("member_level_id = 0 OR member_level_id IS NULL").
		Updates(map[string]interface{}{
			"member_level_id": defaultLevelID,
			"updated_at":      time.Now(),
		})
	return result.RowsAffected, result.Error
}

// UpdateTOTPPending 写入待绑定 secret 与过期时间
func (r *GormUserRepository) UpdateTOTPPending(userID uint, encSecret string, expiresAt time.Time) error {
	if userID == 0 {
		return errors.New("invalid user id")
	}
	return r.db.Model(&models.User{}).Where("id = ?", userID).Updates(map[string]interface{}{
		"totp_pending_secret":     encSecret,
		"totp_pending_expires_at": expiresAt,
	}).Error
}

// UpdateTOTPEnabled 完成绑定：迁移 pending → 正式 secret，写入恢复码，清空 pending；
// 同时 TokenVersion++ 强制其他设备的旧 session 失效（提升安全级别等同于改密码）。
func (r *GormUserRepository) UpdateTOTPEnabled(userID uint, encSecret string, enabledAt time.Time, recoveryCodesJSON string) error {
	if userID == 0 {
		return errors.New("invalid user id")
	}
	return r.db.Model(&models.User{}).Where("id = ?", userID).Updates(map[string]interface{}{
		"totp_secret":             encSecret,
		"totp_enabled_at":         enabledAt,
		"totp_pending_secret":     "",
		"totp_pending_expires_at": nil,
		"recovery_codes":          recoveryCodesJSON,
		"token_version":           gorm.Expr("token_version + 1"),
		"token_invalid_before":    enabledAt,
	}).Error
}

// ReplaceRecoveryCodesIfCurrent atomically replaces the exact recovery-code
// generation observed by the verifier; obsolete writes cannot resurrect codes.
func (r *GormUserRepository) ReplaceRecoveryCodesIfCurrent(userID uint, expectedJSON string, enabledAt time.Time, tokenVersion uint64, replacementJSON string) (bool, error) {
	if userID == 0 || enabledAt.IsZero() {
		return false, errors.New("invalid user recovery-code subject")
	}
	result := r.db.Model(&models.User{}).
		Where("id = ? AND totp_enabled_at = ? AND token_version = ? AND recovery_codes = ?", userID, enabledAt, tokenVersion, expectedJSON).
		Update("recovery_codes", replacementJSON)
	return result.RowsAffected == 1, result.Error
}

// ClearTOTP 清空所有 TOTP 字段，TokenVersion++ 强制下线
func (r *GormUserRepository) ClearTOTP(userID uint) error {
	if userID == 0 {
		return errors.New("invalid user id")
	}
	now := time.Now()
	return r.db.Model(&models.User{}).Where("id = ?", userID).Updates(map[string]interface{}{
		"totp_secret":             "",
		"totp_enabled_at":         nil,
		"totp_pending_secret":     "",
		"totp_pending_expires_at": nil,
		"recovery_codes":          "",
		"token_version":           gorm.Expr("token_version + 1"),
		"token_invalid_before":    now,
	}).Error
}

// RecordLoginIfCurrent records only the login timestamp; a concurrent credential
// revocation, deletion, disable, or second-factor change invalidates the snapshot.
func (r *GormUserRepository) RecordLoginIfCurrent(id uint, tokenVersion uint64, totpEnabled bool, at time.Time) (bool, error) {
	if id == 0 || at.IsZero() {
		return false, errors.New("invalid login snapshot")
	}
	q := r.db.Model(&models.User{}).Where("id = ? AND token_version = ?", id, tokenVersion)
	q = q.Where("LOWER(status) = ?", constants.UserStatusActive)
	if totpEnabled {
		q = q.Where("totp_enabled_at IS NOT NULL")
	} else {
		q = q.Where("totp_enabled_at IS NULL")
	}
	result := q.UpdateColumn("last_login_at", gorm.Expr("CASE WHEN last_login_at IS NULL OR last_login_at < ? THEN ? ELSE last_login_at END", at, at))
	return result.RowsAffected == 1, result.Error
}

// UpdatePasswordIfCurrent rotates credentials only for the verified account
// snapshot. Never overwrite other fields or restore a concurrently retired version.
func (r *GormUserRepository) UpdatePasswordIfCurrent(id uint, tokenVersion uint64, email, passwordHash string, at time.Time) (bool, error) {
	if id == 0 || email == "" || passwordHash == "" || at.IsZero() {
		return false, errors.New("invalid password update snapshot")
	}
	result := r.db.Model(&models.User{}).
		Where("id = ? AND token_version = ? AND email = ?", id, tokenVersion, email).
		Updates(map[string]interface{}{
			"password_hash": passwordHash,
			"password_setup_required": false,
			"token_version": gorm.Expr("token_version + 1"),
			"token_invalid_before": gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END", at, at),
			"updated_at": at,
		})
	return result.RowsAffected == 1, result.Error
}

// UpdateProfileIfCurrent writes only the supplied profile fields.
func (r *GormUserRepository) UpdateProfileIfCurrent(id uint, tokenVersion uint64, nickname, locale *string, at time.Time) (bool, error) {
	if id == 0 || at.IsZero() || (nickname == nil && locale == nil) {
		return false, errors.New("invalid profile snapshot")
	}
	fields := map[string]interface{}{"updated_at": at}
	if nickname != nil { fields["display_name"] = *nickname }
	if locale != nil { fields["locale"] = *locale }
	result := r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND LOWER(status) = ?", id, tokenVersion, constants.UserStatusActive).Updates(fields)
	return result.RowsAffected == 1, result.Error
}

// ChangeEmailIfCurrent binds the verified old address and credential generation.
func (r *GormUserRepository) ChangeEmailIfCurrent(id uint, tokenVersion uint64, oldEmail, newEmail string, at time.Time) (bool, error) {
	if id == 0 || oldEmail == "" || newEmail == "" || at.IsZero() {
		return false, errors.New("invalid email update snapshot")
	}
	result := r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND email = ? AND LOWER(status) = ?", id, tokenVersion, oldEmail, constants.UserStatusActive).
		Updates(map[string]interface{}{"email": newEmail, "email_verified_at": at, "updated_at": at})
	return result.RowsAffected == 1, result.Error
}

// NormalizeVirtualEmailIfCurrent never overwrites a newer real email or credentials.
func (r *GormUserRepository) NormalizeVirtualEmailIfCurrent(id uint, tokenVersion uint64, email string, at time.Time) (bool, error) {
	if id == 0 || email == "" || at.IsZero() {
		return false, errors.New("invalid virtual email snapshot")
	}
	result := r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND email = ?", id, tokenVersion, email).
		Updates(map[string]interface{}{"email_verified_at": nil, "updated_at": at})
	return result.RowsAffected == 1, result.Error
}

// UpdateAdminUserIfCurrent preserves unrelated financial, profile and security
// state and never restores a retired credential, email or account status.
func (r *GormUserRepository) UpdateAdminUserIfCurrent(id uint, version uint64, email, status string, patch AdminUserPatch, at time.Time) (bool, error) {
	if id == 0 || email == "" || at.IsZero() { return false, errors.New("invalid admin user snapshot") }
	fields := map[string]interface{}{}
	revoke := false
	if patch.Email != nil { fields["email"] = *patch.Email }
	if patch.DisplayName != nil { fields["display_name"] = *patch.DisplayName }
	if patch.Locale != nil { fields["locale"] = *patch.Locale }
	if patch.AdminNote != nil { fields["admin_note"] = *patch.AdminNote }
	if patch.EmailVerified != nil {
		if *patch.EmailVerified { fields["email_verified_at"] = at } else { fields["email_verified_at"] = nil }
	}
	if patch.PasswordHash != nil {
		if *patch.PasswordHash == "" { return false, errors.New("invalid password hash") }
		fields["password_hash"] = *patch.PasswordHash
		fields["password_setup_required"] = false
		revoke = true
	}
	if patch.Status != nil {
		if *patch.Status != constants.UserStatusActive && *patch.Status != constants.UserStatusDisabled { return false, errors.New("invalid user status") }
		fields["status"] = *patch.Status
		if *patch.Status == constants.UserStatusDisabled { revoke = true }
	}
	if len(fields) == 0 { return false, errors.New("empty user patch") }
	if revoke {
		fields["token_version"] = gorm.Expr("token_version + 1")
		fields["token_invalid_before"] = gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END", at, at)
	}
	fields["updated_at"] = at
	result := r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND email = ? AND status = ?", id, version, email, status).Updates(fields)
	return result.RowsAffected == 1, result.Error
}

// UpdateTOTPEnabledIfCurrent consumes exactly the pending setup and account
// generation verified by the request; a concurrent reset or replacement wins.
func (r *GormUserRepository) UpdateTOTPEnabledIfCurrent(id uint, tokenVersion uint64, pendingSecret string, pendingExpiry, checkedAt time.Time, encSecret string, enabledAt time.Time, recoveryCodesJSON string) (bool, error) {
	if id == 0 || pendingSecret == "" || encSecret == "" || checkedAt.IsZero() || !pendingExpiry.After(checkedAt) {
		return false, nil
	}
	q := r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND totp_enabled_at IS NULL AND totp_pending_secret = ? AND totp_pending_expires_at = ? AND totp_pending_expires_at > ?", id, tokenVersion, pendingSecret, pendingExpiry, checkedAt)
	q = q.Where("LOWER(status) = ?", constants.UserStatusActive)
	result := q.Updates(map[string]interface{}{
		"totp_secret": encSecret, "totp_enabled_at": enabledAt,
		"totp_pending_secret": "", "totp_pending_expires_at": nil,
		"recovery_codes": recoveryCodesJSON,
		"token_version": gorm.Expr("token_version + 1"),
		"token_invalid_before": enabledAt,
	})
	return result.RowsAffected == 1, result.Error
}

// UpdateTOTPPendingIfCurrent replaces or retires only the exact pending
// setup generation observed by an authenticated, still current request.
func (r *GormUserRepository) UpdateTOTPPendingIfCurrent(id uint, version uint64, previousSecret string, previousExpiry *time.Time, secret string, expiry *time.Time) (bool,error) {
    if id == 0 { return false,errors.New("invalid pending setup snapshot") }
    q:=r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND totp_enabled_at IS NULL AND COALESCE(totp_pending_secret,'') = ?",id,version,previousSecret)
    q=q.Where("LOWER(TRIM(status)) = ?",constants.UserStatusActive)
    if previousExpiry == nil { q=q.Where("totp_pending_expires_at IS NULL") } else { q=q.Where("totp_pending_expires_at = ?",*previousExpiry) }
    result:=q.Updates(map[string]interface{}{"totp_pending_secret":secret,"totp_pending_expires_at":expiry})
    return result.RowsAffected==1,result.Error
}

// ClearTOTPIfCurrent is the self-service disable boundary. A valid code from
// an old enrollment must never clear a replacement enrollment.
func (r *GormUserRepository) ClearTOTPIfCurrent(id uint,version uint64,enabledAt time.Time,secret string)(bool,error){
    if id==0||enabledAt.IsZero()||secret==""{return false,errors.New("invalid active TOTP snapshot")}
    now:=time.Now()
    q:=r.db.Model(&models.User{}).Where("id = ? AND token_version = ? AND totp_enabled_at = ? AND totp_secret = ?",id,version,enabledAt,secret)
    q=q.Where("LOWER(TRIM(status)) = ?",constants.UserStatusActive)
    result:=q.Updates(map[string]interface{}{
        "totp_secret":"","totp_enabled_at":nil,"totp_pending_secret":"","totp_pending_expires_at":nil,"recovery_codes":"",
        "token_version":gorm.Expr("token_version + 1"),
        "token_invalid_before":gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END",now,now),
    })
    return result.RowsAffected==1,result.Error
}
