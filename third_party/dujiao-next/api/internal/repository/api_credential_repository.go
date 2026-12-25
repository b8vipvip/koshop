package repository

import (
	"time"
	"github.com/dujiao-next/internal/constants"
	"gorm.io/gorm/logger"
	"errors"

	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
)

// ApiCredentialRepository API 凭证数据访问接口
type ApiCredentialRepository interface {
	GetByID(id uint) (*models.ApiCredential, error)
	GetByUserID(userID uint) (*models.ApiCredential, error)
	GetAnyByUserID(userID uint) (*models.ApiCredential, error)
	GetByApiKey(apiKey string) (*models.ApiCredential, error)
	Create(cred *models.ApiCredential) error
	UpdateIfCurrent(before,next *models.ApiCredential,restore bool)(bool,error)
	RecordUseIfCurrent(before *models.ApiCredential,at time.Time)(bool,error)
	IsCurrentActive(before *models.ApiCredential)(bool,error)
	Delete(id uint) error
	List(filter ApiCredentialListFilter) ([]models.ApiCredential, int64, error)
}

// ApiCredentialListFilter 凭证列表筛选
type ApiCredentialListFilter struct {
	Status string
	UserID uint
	Search string // 按邮箱或昵称搜索
	Pagination
}

// GormApiCredentialRepository GORM 实现
type GormApiCredentialRepository struct {
	db *gorm.DB
}

// NewApiCredentialRepository 创建凭证仓库
func NewApiCredentialRepository(db *gorm.DB) *GormApiCredentialRepository {
	return &GormApiCredentialRepository{db: db}
}

// GetByID 根据 ID 获取
func (r *GormApiCredentialRepository) GetByID(id uint) (*models.ApiCredential, error) {
	var cred models.ApiCredential
	if err := r.db.First(&cred, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &cred, nil
}

// GetByUserID 根据用户 ID 获取
func (r *GormApiCredentialRepository) GetByUserID(userID uint) (*models.ApiCredential, error) {
	var cred models.ApiCredential
	if err := r.db.Where("user_id = ?", userID).First(&cred).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &cred, nil
}

// GetAnyByUserID 根据用户 ID 获取，包含软删除记录。
func (r *GormApiCredentialRepository) GetAnyByUserID(userID uint) (*models.ApiCredential, error) {
	var cred models.ApiCredential
	if err := r.db.Unscoped().Where("user_id = ?", userID).First(&cred).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &cred, nil
}

// GetByApiKey 根据 API Key 获取（预加载 User 用于状态校验）
func (r *GormApiCredentialRepository) GetByApiKey(apiKey string) (*models.ApiCredential, error) {
	var cred models.ApiCredential
	if err := r.db.Session(&gorm.Session{Logger:logger.Default.LogMode(logger.Silent)}).Preload("User").Where("api_key = ?", apiKey).First(&cred).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &cred, nil
}

// Create 创建凭证
func (r *GormApiCredentialRepository) Create(cred *models.ApiCredential) error {
	return r.db.Create(cred).Error
}

// UpdateIfCurrent writes one observed credential generation, including the
// explicit reapplication of that exact deleted row. No Save/upsert fallback.
func (r *GormApiCredentialRepository) UpdateIfCurrent(before,next *models.ApiCredential,restore bool)(bool,error){
    if before==nil||next==nil||before.ID==0||before.ID!=next.ID||before.UserID!=next.UserID||restore!=before.DeletedAt.Valid||next.DeletedAt.Valid{return false,errors.New("invalid credential snapshot")}
    q:=r.db.Session(&gorm.Session{Logger:logger.Default.LogMode(logger.Silent)}).Unscoped().Model(&models.ApiCredential{}).Where("id = ? AND user_id = ? AND COALESCE(api_key,'') = ? AND COALESCE(api_secret,'') = ? AND status = ? AND is_active = ? AND updated_at = ?",before.ID,before.UserID,before.ApiKey,before.ApiSecret,before.Status,before.IsActive,before.UpdatedAt)
    if restore{q=q.Where("deleted_at = ?",before.DeletedAt.Time)}else{q=q.Where("deleted_at IS NULL")}
    fields:=map[string]interface{}{"api_key":next.ApiKey,"api_secret":next.ApiSecret,"status":next.Status,"is_active":next.IsActive,"reject_reason":next.RejectReason,"approved_at":next.ApprovedAt}
    if restore{fields["deleted_at"]=nil}
    // A new key/secret has no last-used telemetry from the retired key.
    if restore||before.ApiKey!=next.ApiKey||before.ApiSecret!=next.ApiSecret{fields["last_used_at"]=nil}
    result:=q.Updates(fields)
    return result.RowsAffected==1,result.Error
}

// RecordUseIfCurrent is a narrow, authoritative final authentication check:
// exact key/secret, still approved and active, still-active owning user and
// exact observed user credential version. No stale full-row or association Save.
func (r *GormApiCredentialRepository) activeCredentialSnapshot(before *models.ApiCredential)*gorm.DB{
    return r.db.Session(&gorm.Session{Logger:logger.Default.LogMode(logger.Silent)}).Model(&models.ApiCredential{}).
        Where("id = ? AND user_id = ? AND api_key = ? AND api_secret = ? AND status = ? AND is_active = ?",before.ID,before.UserID,before.ApiKey,before.ApiSecret,constants.ApiCredentialStatusApproved,true).
        Where("EXISTS (SELECT 1 FROM users WHERE users.id = api_credentials.user_id AND users.deleted_at IS NULL AND users.status = ? AND users.token_version = ?)",constants.UserStatusActive,before.User.TokenVersion)
}
func validCredentialSnapshot(before *models.ApiCredential)bool{
    return before!=nil&&before.ID!=0&&before.User!=nil&&before.User.ID==before.UserID
}
func (r *GormApiCredentialRepository) RecordUseIfCurrent(before *models.ApiCredential,at time.Time)(bool,error){
    if !validCredentialSnapshot(before)||at.IsZero(){return false,errors.New("invalid API credential snapshot")}
    result:=r.activeCredentialSnapshot(before).UpdateColumn("last_used_at",gorm.Expr("CASE WHEN last_used_at IS NULL OR last_used_at < ? THEN ? ELSE last_used_at END",at,at))
    return result.RowsAffected==1,result.Error
}

// IsCurrentActive checks the exact approved credential and active owning
// account for outbound operations without recording inbound-use telemetry.
func (r *GormApiCredentialRepository) IsCurrentActive(before *models.ApiCredential)(bool,error){
    if !validCredentialSnapshot(before){return false,errors.New("invalid API credential snapshot")}
    var count int64
    err:=r.activeCredentialSnapshot(before).Count(&count).Error
    return count==1,err
}

// Delete 软删除凭证
func (r *GormApiCredentialRepository) Delete(id uint) error {
	return r.db.Delete(&models.ApiCredential{}, id).Error
}

// List 列表查询
func (r *GormApiCredentialRepository) List(filter ApiCredentialListFilter) ([]models.ApiCredential, int64, error) {
	var creds []models.ApiCredential
	var total int64

	q := r.db.Model(&models.ApiCredential{})
	if filter.Status != "" {
		q = q.Where("status = ?", filter.Status)
	}
	if filter.UserID > 0 {
		q = q.Where("user_id = ?", filter.UserID)
	}
	if filter.Search != "" {
		// 按邮箱或昵称搜索：需要 JOIN users 表
		q = q.Joins("JOIN users ON users.id = api_credentials.user_id").
			Where("users.email LIKE ? OR users.display_name LIKE ?",
				"%"+filter.Search+"%", "%"+filter.Search+"%")
	}

	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	q = q.Order("api_credentials.created_at DESC")
	if filter.Page > 0 && filter.PageSize > 0 {
		q = q.Offset((filter.Page - 1) * filter.PageSize).Limit(filter.PageSize)
	}

	if err := q.Preload("User").Find(&creds).Error; err != nil {
		return nil, 0, err
	}

	return creds, total, nil
}
