package repository

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/telegramidentity"

	"gorm.io/gorm"
)

// TelegramUserListFilter Telegram 用户筛选条件。
type TelegramUserListFilter struct {
	Page             int
	PageSize         int
	Keyword          string
	DisplayName      string
	TelegramUsername string
	TelegramUserID   string
	CreatedFrom      *time.Time
	CreatedTo        *time.Time
	UserIDs          []uint
}

// TelegramUserListItem Telegram 用户候选项。
type TelegramUserListItem struct {
	UserID           uint      `json:"user_id"`
	DisplayName      string    `json:"display_name"`
	UserEmail        string    `json:"user_email"`
	TelegramUsername string    `json:"telegram_username"`
	TelegramUserID   string    `json:"telegram_user_id"`
	BoundAt          time.Time `json:"bound_at"`
	UserCreatedAt    time.Time `json:"user_created_at"`
}

// UserOAuthIdentityRepository 用户第三方身份映射仓储接口
type UserOAuthIdentityRepository interface {
	GetByProviderUserID(provider, providerUserID string) (*models.UserOAuthIdentity, error)
	GetByUserProvider(userID uint, provider string) (*models.UserOAuthIdentity, error)
	ListByUserID(userID uint) ([]models.UserOAuthIdentity, error)
	ListTelegramUsers(filter TelegramUserListFilter) ([]TelegramUserListItem, int64, error)
	Create(identity *models.UserOAuthIdentity) error
	CreateForCurrentUser(identity *models.UserOAuthIdentity, user *models.User) error
	UpdateProfileIfCurrent(before, next *models.UserOAuthIdentity) (bool, error)
	IsCurrent(before *models.UserOAuthIdentity) (bool, error)
	IsCurrentOwner(identity *models.UserOAuthIdentity,user *models.User)(bool,error)
	MoveIfCurrent(before, next *models.UserOAuthIdentity, previous, target *models.User) (bool, error)
	DeleteIfCurrent(before *models.UserOAuthIdentity, user *models.User) (bool, error)
	DeleteByID(id uint) error
	WithTx(tx *gorm.DB) *GormUserOAuthIdentityRepository
}

// GormUserOAuthIdentityRepository GORM 实现
type GormUserOAuthIdentityRepository struct {
	db *gorm.DB
}

// NewUserOAuthIdentityRepository 创建仓储
func NewUserOAuthIdentityRepository(db *gorm.DB) *GormUserOAuthIdentityRepository {
	return &GormUserOAuthIdentityRepository{db: db}
}

// WithTx 绑定事务
func (r *GormUserOAuthIdentityRepository) WithTx(tx *gorm.DB) *GormUserOAuthIdentityRepository {
	if tx == nil {
		return r
	}
	return &GormUserOAuthIdentityRepository{db: tx}
}

// GetByProviderUserID 按提供方用户ID查询绑定
func (r *GormUserOAuthIdentityRepository) GetByProviderUserID(provider, providerUserID string) (*models.UserOAuthIdentity, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	providerUserID = strings.TrimSpace(providerUserID)
	if provider == "" || providerUserID == "" {
		return nil, nil
	}
	var identity models.UserOAuthIdentity
	if err := r.db.Where("provider = ? AND provider_user_id = ?", provider, providerUserID).First(&identity).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &identity, nil
}

// GetByUserProvider 按用户查询某个提供方绑定
func (r *GormUserOAuthIdentityRepository) GetByUserProvider(userID uint, provider string) (*models.UserOAuthIdentity, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	if userID == 0 || provider == "" {
		return nil, nil
	}
	var identities []models.UserOAuthIdentity
	if err := r.db.Where("user_id = ? AND provider = ?", userID, provider).Limit(2).Find(&identities).Error; err != nil { return nil, err }
	if len(identities) == 0 { return nil, nil }
	if len(identities) != 1 { return nil, ErrOAuthUserProviderConflict }
	return &identities[0], nil
}

// ListByUserID 查询用户全部第三方绑定。
func (r *GormUserOAuthIdentityRepository) ListByUserID(userID uint) ([]models.UserOAuthIdentity, error) {
	if userID == 0 {
		return []models.UserOAuthIdentity{}, nil
	}
	var identities []models.UserOAuthIdentity
	if err := r.db.Where("user_id = ?", userID).Order("created_at DESC").Find(&identities).Error; err != nil {
		return nil, err
	}
	return identities, nil
}

// ListTelegramUsers 查询 Telegram 用户候选列表。
func (r *GormUserOAuthIdentityRepository) ListTelegramUsers(filter TelegramUserListFilter) ([]TelegramUserListItem, int64, error) {
	query := r.db.Table("user_oauth_identities").
		Select(""+
			"users.id AS user_id, "+
			"users.display_name AS display_name, "+
			"users.email AS user_email, "+
			"user_oauth_identities.username AS telegram_username, "+
			"user_oauth_identities.provider_user_id AS telegram_user_id, "+
			"user_oauth_identities.created_at AS bound_at, "+
			"users.created_at AS user_created_at").
		Joins("JOIN users ON users.id = user_oauth_identities.user_id").
		Where("user_oauth_identities.provider = ?", "telegram").
		Where("users.deleted_at IS NULL")

	if len(filter.UserIDs) > 0 {
		query = query.Where("users.id IN ?", filter.UserIDs)
	}

	if keyword := strings.TrimSpace(filter.Keyword); keyword != "" {
		like := "%" + keyword + "%"
		query = query.Where(
			"users.display_name LIKE ? OR user_oauth_identities.username LIKE ? OR user_oauth_identities.provider_user_id LIKE ?",
			like, like, like,
		)
	}
	if value := strings.TrimSpace(filter.DisplayName); value != "" {
		query = query.Where("users.display_name LIKE ?", "%"+value+"%")
	}
	if value := strings.TrimSpace(filter.TelegramUsername); value != "" {
		query = query.Where("user_oauth_identities.username LIKE ?", "%"+value+"%")
	}
	if value := strings.TrimSpace(filter.TelegramUserID); value != "" {
		query = query.Where("user_oauth_identities.provider_user_id LIKE ?", "%"+value+"%")
	}
	if filter.CreatedFrom != nil {
		query = query.Where("user_oauth_identities.created_at >= ?", *filter.CreatedFrom)
	}
	if filter.CreatedTo != nil {
		query = query.Where("user_oauth_identities.created_at <= ?", *filter.CreatedTo)
	}

	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	if filter.PageSize > 0 {
		query = applyPagination(query, filter.Page, filter.PageSize)
	}

	var items []TelegramUserListItem
	if err := query.Order("user_oauth_identities.created_at DESC").Scan(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// Create 创建绑定
func (r *GormUserOAuthIdentityRepository) Create(identity *models.UserOAuthIdentity) error {
	if identity == nil {
		return nil
	}
	return r.db.Create(identity).Error
}

var ErrOAuthUserProviderConflict = errors.New("OAuth account already has a provider binding")

// CreateForCurrentUser checks the current account and the user/provider
// predicate in a serializable transaction. Ordinary Create is retained for
// fixtures/imports; authenticated binding paths must use this method.
func (r *GormUserOAuthIdentityRepository) CreateForCurrentUser(identity *models.UserOAuthIdentity, user *models.User) error {
    if identity == nil || user == nil || user.ID == 0 || identity.UserID != user.ID || identity.Provider != strings.ToLower(strings.TrimSpace(identity.Provider)) || identity.Provider == "" || strings.TrimSpace(identity.ProviderUserID) == "" {
        return errors.New("invalid OAuth creation snapshot")
    }
    return r.db.Transaction(func(tx *gorm.DB) error {
        var count int64
        if err := tx.Model(&models.User{}).Where("id = ? AND email = ? AND token_version = ? AND LOWER(TRIM(status)) = ?", user.ID,user.Email,user.TokenVersion,constants.UserStatusActive).Count(&count).Error; err != nil { return err }
        if count != 1 { return errOAuthSnapshotChanged }
        if err := tx.Model(&models.UserOAuthIdentity{}).Where("user_id = ? AND provider = ?",user.ID,identity.Provider).Count(&count).Error;err != nil { return err }
        if count != 0 { return ErrOAuthUserProviderConflict }
        return tx.Create(identity).Error
    }, &sql.TxOptions{Isolation:sql.LevelSerializable})
}

// identitySnapshot scopes a write to one observed ownership generation.
func (r *GormUserOAuthIdentityRepository) identitySnapshot(before *models.UserOAuthIdentity) *gorm.DB {
	return r.db.Model(&models.UserOAuthIdentity{}).Where("id = ? AND user_id = ? AND provider = ? AND provider_user_id = ? AND updated_at = ?", before.ID, before.UserID, before.Provider, before.ProviderUserID, before.UpdatedAt)
}

func (r *GormUserOAuthIdentityRepository) IsCurrent(before *models.UserOAuthIdentity) (bool, error) {
	if before == nil || before.ID == 0 { return false, nil }
	var count int64
	err := r.identitySnapshot(before).Count(&count).Error
	return count == 1, err
}

// UpdateProfileIfCurrent cannot reassign or resurrect a stale identity.
func (r *GormUserOAuthIdentityRepository) UpdateProfileIfCurrent(before, next *models.UserOAuthIdentity) (bool, error) {
	if before == nil || next == nil || before.ID == 0 || before.ID != next.ID || before.UserID != next.UserID || before.Provider != next.Provider {
		return false, errors.New("invalid OAuth identity profile snapshot")
	}
	result := r.identitySnapshot(before).Updates(map[string]interface{}{
		"provider_user_id": next.ProviderUserID, "username": next.Username,
		"avatar_url": next.AvatarURL, "auth_at": next.AuthAt, "updated_at": next.UpdatedAt,
	})
	return result.RowsAffected == 1, result.Error
}

var errOAuthSnapshotChanged = errors.New("OAuth identity snapshot changed")

// MoveIfCurrent transfers only the verified placeholder identity, checks both
// account snapshots and retires the former owner's tokens in the same transaction.
func (r *GormUserOAuthIdentityRepository) MoveIfCurrent(before, next *models.UserOAuthIdentity, previous, target *models.User) (bool, error) {
	if before == nil || next == nil || previous == nil || target == nil || before.ID == 0 || before.ID != next.ID ||
		before.UserID != previous.ID || next.UserID != target.ID || previous.ID == target.ID || before.Provider != next.Provider ||
		before.ProviderUserID != next.ProviderUserID || !telegramidentity.IsPlaceholderEmail(previous.Email) {
		return false, errors.New("invalid OAuth identity transfer snapshot")
	}
	err := r.db.Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&models.User{}).Where("id = ? AND email = ? AND token_version = ? AND LOWER(TRIM(status)) = ?", target.ID, target.Email, target.TokenVersion, constants.UserStatusActive).Count(&count).Error; err != nil { return err }
		if count != 1 { return errOAuthSnapshotChanged }
		if err := tx.Model(&models.UserOAuthIdentity{}).Where("user_id = ? AND provider = ? AND id <> ?", target.ID, before.Provider, before.ID).Count(&count).Error; err != nil { return err }
		if count != 0 { return errOAuthSnapshotChanged }
		result := r.WithTx(tx).identitySnapshot(before).Updates(map[string]interface{}{
			"user_id": target.ID, "username": next.Username, "avatar_url": next.AvatarURL,
			"auth_at": next.AuthAt, "updated_at": next.UpdatedAt,
		})
		if result.Error != nil { return result.Error }
		if result.RowsAffected != 1 { return errOAuthSnapshotChanged }
		now := time.Now()
		retired := tx.Model(&models.User{}).Where("id = ? AND email = ? AND status = ? AND token_version = ?", previous.ID, previous.Email, previous.Status, previous.TokenVersion).Updates(map[string]interface{}{
			"token_version": gorm.Expr("token_version + 1"),
			"token_invalid_before": gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END", now, now),
			"updated_at": now,
		})
		if retired.Error != nil { return retired.Error }
		if retired.RowsAffected != 1 { return errOAuthSnapshotChanged }
		return nil
	}, &sql.TxOptions{Isolation:sql.LevelSerializable})
	if errors.Is(err,errOAuthSnapshotChanged) { return false,nil }
	return err == nil,err
}

func (r *GormUserOAuthIdentityRepository) DeleteIfCurrent(before *models.UserOAuthIdentity, user *models.User) (bool, error) {
	if before == nil || user == nil || before.ID == 0 || before.UserID != user.ID || telegramidentity.IsPlaceholderEmail(user.Email) { return false,nil }
	err := r.db.Transaction(func(tx *gorm.DB) error {
		result := r.WithTx(tx).identitySnapshot(before).Delete(&models.UserOAuthIdentity{})
		if result.Error != nil { return result.Error }
		if result.RowsAffected != 1 { return errOAuthSnapshotChanged }
		// Existing JWTs cannot distinguish which provider authenticated them.
		// Revoke the removed provider's existing sessions and in-flight login
		// challenges by rolling the user's credential generation atomically.
		now := time.Now()
		retired := tx.Model(&models.User{}).Where("id = ? AND email = ? AND token_version = ? AND LOWER(TRIM(status)) = ?", user.ID, user.Email, user.TokenVersion, constants.UserStatusActive).Updates(map[string]interface{}{
			"token_version": gorm.Expr("token_version + 1"),
			"token_invalid_before": gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END", now, now),
			"updated_at": now,
		})
		if retired.Error != nil { return retired.Error }
		if retired.RowsAffected != 1 { return errOAuthSnapshotChanged }
		return nil
	}, &sql.TxOptions{Isolation:sql.LevelSerializable})
	if errors.Is(err,errOAuthSnapshotChanged) { return false,nil }
	return err == nil,err
}

// DeleteByID 删除绑定
func (r *GormUserOAuthIdentityRepository) DeleteByID(id uint) error {
	if id == 0 {
		return nil
	}
	return r.db.Delete(&models.UserOAuthIdentity{}, id).Error
}

// IsCurrentOwner proves the mapping and active owner generation in a single
// authoritative database read. Profile-only refreshes do not invalidate
// otherwise current reads; moves/unbind retire the old owner's version.
func (r *GormUserOAuthIdentityRepository) IsCurrentOwner(identity *models.UserOAuthIdentity,user *models.User)(bool,error){
    if identity==nil||user==nil||identity.ID==0||identity.UserID!=user.ID||user.ID==0{return false,nil}
    var count int64
    err:=r.db.Table("user_oauth_identities AS oi").Joins("JOIN users ON users.id = oi.user_id").
        Where("oi.id = ? AND oi.user_id = ? AND oi.provider = ? AND oi.provider_user_id = ? AND users.deleted_at IS NULL AND LOWER(TRIM(users.status)) = ? AND users.token_version = ?",identity.ID,user.ID,identity.Provider,identity.ProviderUserID,constants.UserStatusActive,user.TokenVersion).Count(&count).Error
    return count==1,err
}
