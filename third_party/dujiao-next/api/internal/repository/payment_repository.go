package repository

import (
	"errors"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// PaymentRepository 支付数据访问接口
type PaymentRepository interface {
	Create(payment *models.Payment) error
	Update(payment *models.Payment) error
	PrepareProviderAttempt(p *models.Payment,number string)(bool,error)
	CommitProviderReceipt(p *models.Payment,number string)(bool,error)
	GetByID(id uint) (*models.Payment, error)
	GetByIDs(ids []uint) ([]models.Payment, error)
	GetByGatewayOrderNo(gatewayOrderNo string) (*models.Payment, error)
	GetLatestByProviderRef(providerRef string) (*models.Payment, error)
	ListByOrderID(orderID uint) ([]models.Payment, error)
	GetLatestPendingByOrder(orderID uint, now time.Time) (*models.Payment, error)
	ExpirePendingByOrderIDs(orderIDs []uint, expiredAt time.Time) (int64, error)
	ListAdmin(filter PaymentListFilter) ([]models.Payment, int64, error)
	Transaction(fn func(tx *gorm.DB) error) error
	GetByIDForUpdate(id uint) (*models.Payment, error)
	WithTx(tx *gorm.DB) *GormPaymentRepository
}

// GormPaymentRepository GORM 实现
type GormPaymentRepository struct {
	BaseRepository
}

// NewPaymentRepository 创建支付仓库
func NewPaymentRepository(db *gorm.DB) *GormPaymentRepository {
	return &GormPaymentRepository{BaseRepository: BaseRepository{db: db}}
}

// WithTx 绑定事务
func (r *GormPaymentRepository) WithTx(tx *gorm.DB) *GormPaymentRepository {
	if tx == nil {
		return r
	}
	return &GormPaymentRepository{BaseRepository: BaseRepository{db: tx}}
}

// Create 创建支付记录
func (r *GormPaymentRepository) Create(payment *models.Payment) error {
	return r.db.Create(payment).Error
}

// Update 更新支付记录
func (r *GormPaymentRepository) Update(payment *models.Payment) error {
	return r.db.Save(payment).Error
}

// GetByID 根据 ID 获取支付记录
func (r *GormPaymentRepository) GetByID(id uint) (*models.Payment, error) {
	var payment models.Payment
	if err := r.db.First(&payment, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &payment, nil
}

// GetByIDs 根据 ID 列表获取支付记录
func (r *GormPaymentRepository) GetByIDs(ids []uint) ([]models.Payment, error) {
	if len(ids) == 0 {
		return []models.Payment{}, nil
	}
	var payments []models.Payment
	if err := r.db.Where("id IN ?", ids).Find(&payments).Error; err != nil {
		return nil, err
	}
	return payments, nil
}

// GetByGatewayOrderNo 根据网关订单号获取支付记录
func (r *GormPaymentRepository) GetByGatewayOrderNo(gatewayOrderNo string) (*models.Payment, error) {
	gatewayOrderNo = strings.TrimSpace(gatewayOrderNo)
	if gatewayOrderNo == "" {
		return nil, nil
	}
	var payment models.Payment
	result := r.db.Where("gateway_order_no = ?", gatewayOrderNo).Order("id desc").Limit(1).Find(&payment)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	return &payment, nil
}

// GetLatestByProviderRef 根据第三方流水号获取最新支付记录
func (r *GormPaymentRepository) GetLatestByProviderRef(providerRef string) (*models.Payment, error) {
	providerRef = strings.TrimSpace(providerRef)
	if providerRef == "" {
		return nil, nil
	}
	var payment models.Payment
	result := r.db.Where("provider_ref = ?", providerRef).Order("id desc").Limit(1).Find(&payment)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	return &payment, nil
}

// ListByOrderID 获取订单支付记录
func (r *GormPaymentRepository) ListByOrderID(orderID uint) ([]models.Payment, error) {
	var payments []models.Payment
	if err := r.db.Where("order_id = ?", orderID).Order("id desc").Find(&payments).Error; err != nil {
		return nil, err
	}
	return payments, nil
}

// GetLatestPendingByOrder 获取订单最新待支付记录
func (r *GormPaymentRepository) GetLatestPendingByOrder(orderID uint, now time.Time) (*models.Payment, error) {
	var payment models.Payment
	result := r.db.
		Select("payments.*, payment_channels.name AS channel_name").
		Joins("LEFT JOIN payment_channels ON payment_channels.id = payments.channel_id AND payment_channels.deleted_at IS NULL").
		Where("payments.order_id = ? AND payments.status IN ? AND (payments.expired_at IS NULL OR payments.expired_at > ?) AND ((payments.pay_url IS NOT NULL AND payments.pay_url <> '') OR (payments.qr_code IS NOT NULL AND payments.qr_code <> ''))",
			orderID,
			[]string{constants.PaymentStatusInitiated, constants.PaymentStatusPending},
			now,
		).Order("payments.id desc").Limit(1).Find(&payment)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	return &payment, nil
}

// GetLatestPendingByOrderChannel 获取订单+渠道最新待支付记录
func (r *GormPaymentRepository) GetLatestPendingByOrderChannel(orderID uint, channelID uint, now time.Time) (*models.Payment, error) {
	var payment models.Payment
	result := r.db.Where("order_id = ? AND channel_id = ? AND status IN ? AND (expired_at IS NULL OR expired_at > ?) AND ((pay_url IS NOT NULL AND pay_url <> '') OR (qr_code IS NOT NULL AND qr_code <> ''))",
		orderID,
		channelID,
		[]string{constants.PaymentStatusInitiated, constants.PaymentStatusPending},
		now,
	).Order("id desc").Limit(1).Find(&payment)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	return &payment, nil
}

// ExpirePendingByOrderIDs 将指定订单的未完成支付记录标记为过期。
func (r *GormPaymentRepository) ExpirePendingByOrderIDs(orderIDs []uint, expiredAt time.Time) (int64, error) {
	if len(orderIDs) == 0 {
		return 0, nil
	}
	result := r.db.Model(&models.Payment{}).
		Where("order_id IN ? AND status IN ?", orderIDs, []string{constants.PaymentStatusInitiated, constants.PaymentStatusPending}).
		Updates(map[string]interface{}{
			"status":     constants.PaymentStatusExpired,
			"expired_at": expiredAt,
			"updated_at": expiredAt,
		})
	return result.RowsAffected, result.Error
}

// ListAdmin 管理端支付列表
func (r *GormPaymentRepository) ListAdmin(filter PaymentListFilter) ([]models.Payment, int64, error) {
	query := r.db.Model(&models.Payment{})

	if filter.UserID != 0 {
		query = query.
			Joins("LEFT JOIN orders ON orders.id = payments.order_id").
			Joins("LEFT JOIN wallet_recharge_orders ON wallet_recharge_orders.payment_id = payments.id").
			Where("(orders.user_id = ? OR wallet_recharge_orders.user_id = ?)", filter.UserID, filter.UserID)
	}
	if filter.OrderID != 0 {
		query = query.Where("payments.order_id = ?", filter.OrderID)
	}
	if filter.ChannelID != 0 {
		query = query.Where("payments.channel_id = ?", filter.ChannelID)
	}
	if filter.ProviderType != "" {
		query = query.Where("payments.provider_type = ?", filter.ProviderType)
	}
	if filter.ChannelType != "" {
		query = query.Where("payments.channel_type = ?", filter.ChannelType)
	}
	if filter.Status != "" {
		query = query.Where("payments.status = ?", filter.Status)
	}
    if filter.ReconciliationRequired!=nil{
        query=query.Where("payments.reconciliation_required = ?",*filter.ReconciliationRequired)
    }
	if filter.CreatedFrom != nil {
		query = query.Where("payments.created_at >= ?", *filter.CreatedFrom)
	}
	if filter.CreatedTo != nil {
		query = query.Where("payments.created_at <= ?", *filter.CreatedTo)
	}

	if filter.Lightweight {
		query = query.Select(
			"payments.id",
			"payments.order_id",
			"payments.channel_id",
			"payments.provider_type",
			"payments.channel_type",
			"payments.interaction_mode",
			"payments.amount",
			"payments.fee_rate",
			"payments.fee_amount",
			"payments.currency",
			"payments.status",
			"payments.provider_ref",
			"payments.created_at",
			"payments.updated_at",
			"payments.paid_at",
			"payments.expired_at",
			"payments.callback_at",
            "payments.reconciliation_required",
            "payments.reconciliation_reason",
		)
	}

	var total int64
	if !filter.SkipCount {
		if err := query.Count(&total).Error; err != nil {
			return nil, 0, err
		}
	}

	query = applyPagination(query, filter.Page, filter.PageSize)

	var payments []models.Payment
	if err := query.Order("payments.id desc").Find(&payments).Error; err != nil {
		return nil, 0, err
	}
	return payments, total, nil
}

// GetByIDForUpdate 事务中加行锁读取支付单,不存在返回 (nil, nil)。
func (r *GormPaymentRepository) GetByIDForUpdate(id uint) (*models.Payment, error) {
	if id == 0 {
		return nil, nil
	}
	var payment models.Payment
	if err := r.db.Clauses(clause.Locking{Strength: "UPDATE"}).First(&payment, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &payment, nil
}

// ListUnsettledAttempts includes initiated rows without a URL and locally
// expired pending rows until an authoritative terminal transition resolves them.
func (r *GormPaymentRepository) ListUnsettledAttempts(orderID uint)([]models.Payment,error){
    var rows []models.Payment
    err:=r.db.Where("order_id = ? AND (reconciliation_required = ? OR status IN ?)",orderID,true,[]string{constants.PaymentStatusInitiated,constants.PaymentStatusPending}).Order("id desc").Limit(2).Find(&rows).Error
    return rows,err
}

// PrepareProviderAttempt durably reserves the one outbound gateway attempt
// before the request; provider_ref initially holds the business/gateway number.
func (r *GormPaymentRepository) PrepareProviderAttempt(p *models.Payment,number string)(bool,error){
    if p==nil||p.ID==0||strings.TrimSpace(number)==""{return false,errors.New("invalid payment attempt")}
    result:=r.db.Model(&models.Payment{}).Where("id = ? AND order_id = ? AND channel_id = ? AND status = ? AND COALESCE(provider_ref,'') = '' AND COALESCE(gateway_order_no,'') = '' AND reconciliation_required = ?",p.ID,p.OrderID,p.ChannelID,constants.PaymentStatusInitiated,false).
        Updates(map[string]interface{}{"gateway_order_no":p.GatewayOrderNo,"provider_ref":number})
    return result.RowsAffected==1,result.Error
}

// CommitProviderReceipt fills only fields owned by the initial provider
// response while unresolved. Never replace a callback's terminal state.
func (r *GormPaymentRepository) CommitProviderReceipt(p *models.Payment,number string)(bool,error){
    if p==nil||p.ID==0{return false,errors.New("invalid provider receipt")}
    fields:=map[string]interface{}{
        "pay_url":p.PayURL,"qr_code":p.QRCode,"currency":p.Currency,"amount":p.Amount,
        "provider_ref":gorm.Expr("CASE WHEN provider_ref IS NULL OR provider_ref = '' OR provider_ref = ? THEN ? ELSE provider_ref END",number,p.ProviderRef),
        "status":constants.PaymentStatusPending,
    }
    if p.ProviderPayload!=nil{fields["provider_payload"]=gorm.Expr("CASE WHEN provider_payload IS NULL THEN ? ELSE provider_payload END",p.ProviderPayload)}
    result:=r.db.Model(&models.Payment{}).Where("id = ? AND order_id = ? AND channel_id = ? AND COALESCE(gateway_order_no,'') = ? AND status IN ?",p.ID,p.OrderID,p.ChannelID,p.GatewayOrderNo,[]string{constants.PaymentStatusInitiated,constants.PaymentStatusPending}).Where("reconciliation_required = ?", false).Updates(fields)
    return result.RowsAffected==1,result.Error
}
