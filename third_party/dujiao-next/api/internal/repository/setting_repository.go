package repository

import (
	"database/sql"
	"errors"

	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
    "gorm.io/gorm/clause"
)

// SettingRepository 设置数据访问接口
type SettingRepository interface {
	GetByKey(key string) (*models.Setting, error)
    GetByKeyForShare(tx *gorm.DB,key string) (*models.Setting,error)
	Upsert(key string, value models.JSON) (*models.Setting, error)
	Mutate(key string, transform func(models.JSON)(models.JSON,error)) (*models.Setting,error)
}

// GormSettingRepository GORM 实现
type GormSettingRepository struct {
	db *gorm.DB
}

// NewSettingRepository 创建设置仓库
func NewSettingRepository(db *gorm.DB) *GormSettingRepository {
	return &GormSettingRepository{db: db}
}

// GetByKey 获取设置
func (r *GormSettingRepository) GetByKey(key string) (*models.Setting, error) {
	var setting models.Setting
	if err := r.db.Where("key = ?", key).First(&setting).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &setting, nil
}

// GetByKeyForShare reads the current configuration inside the caller's
// financial transaction. PostgreSQL holds the shared row lock until commit;
// SQLite's transaction snapshot either remains valid or fails on a write
// after a competing commit. A missing setting remains absent and disabled.
func (r *GormSettingRepository) GetByKeyForShare(tx *gorm.DB,key string)(*models.Setting,error){
    if tx==nil{return nil,errors.New("setting authority requires transaction")}
    var setting models.Setting
    err:=tx.Clauses(clause.Locking{Strength:"SHARE"}).Where("key = ?",key).Take(&setting).Error
    if errors.Is(err,gorm.ErrRecordNotFound){return nil,nil}
    if err!=nil{return nil,err}
    return &setting,nil
}

// Upsert 更新或创建设置
func (r *GormSettingRepository) Upsert(key string, value models.JSON) (*models.Setting, error) {
	setting, err := r.GetByKey(key)
	if err != nil {
		return nil, err
	}
	if setting == nil {
		setting = &models.Setting{
			Key:       key,
			ValueJSON: value,
		}
		if err := r.db.Create(setting).Error; err != nil {
			return nil, err
		}
		return setting, nil
	}

	setting.ValueJSON = value
	if err := r.db.Save(setting).Error; err != nil {
		return nil, err
	}
	return setting, nil
}

// Mutate derives a replacement from the authoritative database value and
// persists it in one serializable transaction. A concurrent first insert or
// serialization conflict fails rather than committing a stale replacement.
func (r *GormSettingRepository) Mutate(key string,transform func(models.JSON)(models.JSON,error))(*models.Setting,error){
    if key==""||transform==nil{return nil,errors.New("invalid setting mutation")}
    var saved *models.Setting
    err:=r.db.Transaction(func(tx *gorm.DB)error{
        repo:=NewSettingRepository(tx)
        previous,err:=repo.GetByKey(key)
        if err!=nil{return err}
        var value models.JSON
        if previous!=nil{value=previous.ValueJSON}
        next,err:=transform(value)
        if err!=nil{return err}
        if previous==nil{
            saved=&models.Setting{Key:key,ValueJSON:next}
            return tx.Create(saved).Error
        }
        result:=tx.Model(&models.Setting{}).Where("key = ?",key).UpdateColumn("value_json",next)
        if result.Error!=nil{return result.Error}
        if result.RowsAffected!=1{return errors.New("setting changed concurrently")}
        saved=&models.Setting{Key:key,ValueJSON:next}
        return nil
    },&sql.TxOptions{Isolation:sql.LevelSerializable})
    if err!=nil{return nil,err}
    return saved,nil
}
