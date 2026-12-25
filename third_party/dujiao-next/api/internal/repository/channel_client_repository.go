package repository

import (
	"time"
	"errors"

	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
    "gorm.io/gorm/logger"
)

// ChannelClientRepository 渠道客户端数据访问接口
type ChannelClientRepository interface {
	Create(client *models.ChannelClient) error
	FindByID(id uint) (*models.ChannelClient, error)
	FindByChannelKey(key string) (*models.ChannelClient, error)
	FindActiveByChannelType(channelType string) (*models.ChannelClient, error)
	FindAll() ([]models.ChannelClient, error)
	UpdateIfCurrent(before *models.ChannelClient, patch ChannelClientPatch) (bool,error)
	DeleteIfCurrent(before *models.ChannelClient) (bool,error)
	RecordUseIfCurrent(before *models.ChannelClient, at time.Time) (bool,error)
}

// GormChannelClientRepository GORM 实现
type GormChannelClientRepository struct {
	db *gorm.DB
}

// NewChannelClientRepository 创建渠道客户端仓库
func NewChannelClientRepository(db *gorm.DB) *GormChannelClientRepository {
	return &GormChannelClientRepository{db: db}
}

// Channel client rows contain signing keys, ciphertext and bot tokens. GORM
// can interpolate even encrypted credential values into error/trace SQL. Use
// a credential-local silent session without changing logging for other tables.
func (r *GormChannelClientRepository) credentialDB() *gorm.DB {
    return r.db.Session(&gorm.Session{Logger:logger.Default.LogMode(logger.Silent)})
}

// Create 创建渠道客户端
func (r *GormChannelClientRepository) Create(client *models.ChannelClient) error {
	return r.credentialDB().Create(client).Error
}

// FindByID 根据 ID 查找
func (r *GormChannelClientRepository) FindByID(id uint) (*models.ChannelClient, error) {
	var client models.ChannelClient
	if err := r.credentialDB().First(&client, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &client, nil
}

// FindByChannelKey 根据 channel_key 查找
func (r *GormChannelClientRepository) FindByChannelKey(key string) (*models.ChannelClient, error) {
	var client models.ChannelClient
	if err := r.credentialDB().Where("channel_key = ?", key).First(&client).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &client, nil
}

// FindActiveByChannelType 根据 channel_type 查找活跃的渠道客户端（取第一个）
func (r *GormChannelClientRepository) FindActiveByChannelType(channelType string) (*models.ChannelClient, error) {
	var client models.ChannelClient
	if err := r.credentialDB().Where("channel_type = ? AND status = 1", channelType).First(&client).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &client, nil
}

// FindAll 获取所有渠道客户端
func (r *GormChannelClientRepository) FindAll() ([]models.ChannelClient, error) {
	var clients []models.ChannelClient
	if err := r.credentialDB().Order("created_at DESC").Find(&clients).Error; err != nil {
		return nil, err
	}
	return clients, nil
}

// ChannelClientPatch contains only fields editable by explicit admin operations.
type ChannelClientPatch struct{
    Name,Description,BotToken,CallbackURL,ChannelSecret *string
    Status *int
}

func (r *GormChannelClientRepository) clientSnapshot(before *models.ChannelClient)*gorm.DB{
    return r.credentialDB().Model(&models.ChannelClient{}).Where("id = ? AND channel_key = ? AND channel_secret = ? AND status = ? AND updated_at = ? AND name = ? AND COALESCE(description,'') = ? AND COALESCE(bot_token,'') = ? AND COALESCE(callback_url,'') = ?", before.ID,before.ChannelKey,before.ChannelSecret,before.Status,before.UpdatedAt,before.Name,before.Description,before.BotToken,before.CallbackURL)
}

// No Save fallback: stale admin operations cannot restore other fields or a
// soft-deleted credential. Last-used telemetry does not change updated_at.
func (r *GormChannelClientRepository) UpdateIfCurrent(before *models.ChannelClient,patch ChannelClientPatch)(bool,error){
    if before==nil||before.ID==0{return false,errors.New("invalid channel client snapshot")}
    fields:=map[string]interface{}{}
    if patch.Name!=nil{fields["name"]=*patch.Name}
    if patch.Description!=nil{fields["description"]=*patch.Description}
    if patch.BotToken!=nil{fields["bot_token"]=*patch.BotToken}
    if patch.CallbackURL!=nil{fields["callback_url"]=*patch.CallbackURL}
    if patch.ChannelSecret!=nil{fields["channel_secret"]=*patch.ChannelSecret}
    if patch.Status!=nil{fields["status"]=*patch.Status}
    if len(fields)==0{return false,errors.New("empty channel client patch")}
    result:=r.clientSnapshot(before).Updates(fields)
    return result.RowsAffected==1,result.Error
}

func (r *GormChannelClientRepository) DeleteIfCurrent(before *models.ChannelClient)(bool,error){
    if before==nil||before.ID==0{return false,errors.New("invalid channel client snapshot")}
    result:=r.clientSnapshot(before).Delete(&models.ChannelClient{})
    return result.RowsAffected==1,result.Error
}

// Authenticate and record the exact still-active credential together. Never
// mutate a stale full row or regress the observation timestamp.
func (r *GormChannelClientRepository) RecordUseIfCurrent(before *models.ChannelClient,at time.Time)(bool,error){
    if before==nil||before.ID==0||at.IsZero(){return false,errors.New("invalid channel credential snapshot")}
    result:=r.credentialDB().Model(&models.ChannelClient{}).Where("id = ? AND channel_key = ? AND channel_secret = ? AND channel_type = ? AND status = 1",before.ID,before.ChannelKey,before.ChannelSecret,before.ChannelType).UpdateColumn("last_used_at",gorm.Expr("CASE WHEN last_used_at IS NULL OR last_used_at < ? THEN ? ELSE last_used_at END",at,at))
    return result.RowsAffected==1,result.Error
}
