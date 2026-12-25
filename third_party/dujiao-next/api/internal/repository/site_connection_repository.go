package repository

import (
	"time"
	"github.com/dujiao-next/internal/constants"
	"gorm.io/gorm/logger"
	"errors"

	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
)

// SiteConnectionRepository 对接连接数据访问接口
type SiteConnectionRepository interface {
	GetByID(id uint) (*models.SiteConnection, error)
	GetByApiKey(apiKey string) (*models.SiteConnection, error)
	Create(conn *models.SiteConnection) error
	UpdateIfCurrent(before,next *models.SiteConnection)(bool,error)
	RecordPingIfCurrent(before *models.SiteConnection,startedAt time.Time,success bool)(bool,error)
	Delete(id uint) error
	List(filter SiteConnectionListFilter) ([]models.SiteConnection, int64, error)
	ListActive() ([]models.SiteConnection, error)
}

// SiteConnectionListFilter 连接列表筛选
type SiteConnectionListFilter struct {
	Status string
	Pagination
}

// GormSiteConnectionRepository GORM 实现
type GormSiteConnectionRepository struct {
	db *gorm.DB
}

// NewSiteConnectionRepository 创建连接仓库
func NewSiteConnectionRepository(db *gorm.DB) *GormSiteConnectionRepository {
	return &GormSiteConnectionRepository{db: db}
}

// GetByID 根据 ID 获取
func (r *GormSiteConnectionRepository) GetByID(id uint) (*models.SiteConnection, error) {
	var conn models.SiteConnection
	if err := r.db.First(&conn, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &conn, nil
}

// GetByApiKey 根据 ApiKey 获取连接
func (r *GormSiteConnectionRepository) GetByApiKey(apiKey string) (*models.SiteConnection, error) {
	var conn models.SiteConnection
	if err := r.db.Where("api_key = ?", apiKey).First(&conn).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &conn, nil
}

// Create 创建连接
func (r *GormSiteConnectionRepository) Create(conn *models.SiteConnection) error {
	return r.db.Create(conn).Error
}

func (r *GormSiteConnectionRepository) connectionSnapshot(before *models.SiteConnection)*gorm.DB{
    return r.db.Session(&gorm.Session{Logger:logger.Default.LogMode(logger.Silent)}).Model(&models.SiteConnection{}).
        Where("id = ? AND base_url = ? AND api_key = ? AND api_secret = ? AND protocol = ? AND status = ? AND updated_at = ?",before.ID,before.BaseURL,before.ApiKey,before.ApiSecret,before.Protocol,before.Status,before.UpdatedAt)
}

// Persist only an edited current generation; telemetry is not part of an
// administrator's stale form and can never be overwritten by full Save.
func (r *GormSiteConnectionRepository) UpdateIfCurrent(before,next *models.SiteConnection)(bool,error){
    if before==nil||next==nil||before.ID==0||before.ID!=next.ID{return false,errors.New("invalid site connection snapshot")}
    fields:=map[string]interface{}{
        "name":next.Name,"base_url":next.BaseURL,"api_key":next.ApiKey,"api_secret":next.ApiSecret,
        "protocol":next.Protocol,"callback_url":next.CallbackURL,"status":next.Status,"retry_max":next.RetryMax,
        "retry_intervals":next.RetryIntervals,"exchange_rate":next.ExchangeRate,"price_markup_percent":next.PriceMarkupPercent,
        "price_rounding_mode":next.PriceRoundingMode,"auto_sync_price":next.AutoSyncPrice,
    }
    if before.BaseURL!=next.BaseURL||before.ApiKey!=next.ApiKey||before.ApiSecret!=next.ApiSecret||before.Protocol!=next.Protocol{
        fields["last_ping_at"]=nil;fields["last_ping_ok"]=false
        if before.Status==constants.ConnectionStatusActive {fields["status"]=constants.ConnectionStatusPending}
    }
    result:=r.connectionSnapshot(before).Updates(fields)
    return result.RowsAffected==1,result.Error
}

// The request-start timestamp orders concurrent pings. An old successful
// ping cannot activate a replacement or retired connection and an old failed
// ping cannot replace a later observation.
func (r *GormSiteConnectionRepository) RecordPingIfCurrent(before *models.SiteConnection,startedAt time.Time,success bool)(bool,error){
    if before==nil||before.ID==0||startedAt.IsZero(){return false,errors.New("invalid ping snapshot")}
    fields:=map[string]interface{}{"last_ping_at":startedAt,"last_ping_ok":success}
    if success&&before.Status==constants.ConnectionStatusPending{fields["status"]=constants.ConnectionStatusActive}
    result:=r.connectionSnapshot(before).Where("(last_ping_at IS NULL OR last_ping_at < ?)",startedAt).UpdateColumns(fields)
    return result.RowsAffected==1,result.Error
}

// Delete 软删除连接
func (r *GormSiteConnectionRepository) Delete(id uint) error {
	return r.db.Delete(&models.SiteConnection{}, id).Error
}

// List 列表查询
func (r *GormSiteConnectionRepository) List(filter SiteConnectionListFilter) ([]models.SiteConnection, int64, error) {
	var conns []models.SiteConnection
	var total int64

	q := r.db.Model(&models.SiteConnection{})
	if filter.Status != "" {
		q = q.Where("status = ?", filter.Status)
	}

	if err := q.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	q = q.Order("created_at DESC")
	if filter.Page > 0 && filter.PageSize > 0 {
		q = q.Offset((filter.Page - 1) * filter.PageSize).Limit(filter.PageSize)
	}

	if err := q.Find(&conns).Error; err != nil {
		return nil, 0, err
	}

	return conns, total, nil
}

// ListActive 获取所有启用的连接
func (r *GormSiteConnectionRepository) ListActive() ([]models.SiteConnection, error) {
	var conns []models.SiteConnection
	if err := r.db.Where("status = ?", "active").Find(&conns).Error; err != nil {
		return nil, err
	}
	return conns, nil
}
