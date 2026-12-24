package repository

import (
	"database/sql"
	"errors"
	"time"

	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// EmailVerifyCodeRepository 邮箱验证码数据访问接口
type EmailVerifyCodeRepository interface {
	Create(code *models.EmailVerifyCode) error
	ReserveSend(code *models.EmailVerifyCode, interval time.Duration) (bool, error)
	GetLatest(email, purpose string) (*models.EmailVerifyCode, error)
	MarkVerified(id uint, email, purpose string, verifiedAt time.Time, maxAttempts int) (bool, error)
	IncrementAttempt(id uint, email, purpose string, attemptedAt time.Time, maxAttempts int) (bool, error)
}

// GormEmailVerifyCodeRepository GORM 实现
type GormEmailVerifyCodeRepository struct {
	db *gorm.DB
}

// NewEmailVerifyCodeRepository 创建邮箱验证码仓库
func NewEmailVerifyCodeRepository(db *gorm.DB) *GormEmailVerifyCodeRepository {
	return &GormEmailVerifyCodeRepository{db: db}
}

// Create 创建验证码记录
func (r *GormEmailVerifyCodeRepository) Create(code *models.EmailVerifyCode) error {
	return r.db.Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).Create(code).Error
}

// GetLatest 获取最新验证码记录
func (r *GormEmailVerifyCodeRepository) GetLatest(email, purpose string) (*models.EmailVerifyCode, error) {
	var record models.EmailVerifyCode
	if err := r.db.Where("email = ? AND purpose = ?", email, purpose).
		Order("sent_at desc, id desc").
		First(&record).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &record, nil
}

// activeLatestCode builds the same ordering used by GetLatest into the
// write predicate. A code may be consumed/charged only while it is the latest,
// unverified, unexpired record and its attempt budget is still available.
func (r *GormEmailVerifyCodeRepository) activeLatestCode(id uint, email, purpose string, now time.Time, maxAttempts int) *gorm.DB {
	latest := r.db.Model(&models.EmailVerifyCode{}).
		Select("id").
		Where("email = ? AND purpose = ?", email, purpose).
		Order("sent_at desc, id desc").
		Limit(1)
	query := r.db.Model(&models.EmailVerifyCode{}).
		Where("id = ? AND verified_at IS NULL AND expires_at >= ?", id, now).
		Where("id = (?)", latest)
	if maxAttempts > 0 {
		query = query.Where("attempt_count < ?", maxAttempts)
	}
	return query
}

// MarkVerified atomically claims a code. A competing request that observed
// the same pre-claim snapshot receives false, not another success.
func (r *GormEmailVerifyCodeRepository) MarkVerified(id uint, email, purpose string, verifiedAt time.Time, maxAttempts int) (bool, error) {
	result := r.activeLatestCode(id, email, purpose, verifiedAt, maxAttempts).
		Update("verified_at", verifiedAt)
	return result.RowsAffected == 1, result.Error
}

// IncrementAttempt charges one failed attempt atomically against the same
// live record, never exceeding a finite configured budget.
func (r *GormEmailVerifyCodeRepository) IncrementAttempt(id uint, email, purpose string, attemptedAt time.Time, maxAttempts int) (bool, error) {
	result := r.activeLatestCode(id, email, purpose, attemptedAt, maxAttempts).
		UpdateColumn("attempt_count", gorm.Expr("attempt_count + 1"))
	return result.RowsAffected == 1, result.Error
}

// ReserveSend commits the code and cooldown before any external delivery.
// SERIALIZABLE protects the latest-record predicate on Postgres; SQLite
// serializes writers or returns an error. A conflict/error cannot send email.
func (r *GormEmailVerifyCodeRepository) ReserveSend(code *models.EmailVerifyCode, interval time.Duration) (bool, error) {
	if code == nil || code.Email == "" || code.Purpose == "" || code.Code == "" || code.SentAt.IsZero() || interval <= 0 {
		return false, errors.New("invalid verification send reservation")
	}
	reserved := false
	err := r.db.Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)}).Transaction(func(tx *gorm.DB) error {
		txRepo := NewEmailVerifyCodeRepository(tx)
		latest, err := txRepo.GetLatest(code.Email, code.Purpose)
		if err != nil { return err }
		if latest != nil && !latest.SentAt.IsZero() && code.SentAt.Sub(latest.SentAt) < interval { return nil }
		if err := txRepo.Create(code); err != nil { return err }
		reserved = true
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil { return false, err }
	return reserved, nil
}
