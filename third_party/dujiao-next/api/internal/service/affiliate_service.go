package service

import (
	"crypto/rand"
    "errors"
	"math"
	"math/big"
    "sort"
	"strconv"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
    "gorm.io/gorm/clause"
)

const (
	affiliateCodeLength        = 8
	affiliateSplitTypePrefix   = "sp"
	affiliateAttributionWindow = 30 * 24 * time.Hour
	affiliateClickDedupeWindow = 10 * time.Minute
)

// AffiliateService 推广返利业务服务
type AffiliateService struct {
	repo           repository.AffiliateRepository
	userRepo       repository.UserRepository
	orderRepo      repository.OrderRepository
	productRepo    repository.ProductRepository
	settingService *SettingService
}

// NewAffiliateService 创建推广返利服务
func NewAffiliateService(
	repo repository.AffiliateRepository,
	userRepo repository.UserRepository,
	orderRepo repository.OrderRepository,
	productRepo repository.ProductRepository,
	settingService *SettingService,
) *AffiliateService {
	return &AffiliateService{
		repo:           repo,
		userRepo:       userRepo,
		orderRepo:      orderRepo,
		productRepo:    productRepo,
		settingService: settingService,
	}
}

// AffiliateTrackClickInput 推广点击记录输入
type AffiliateTrackClickInput struct {
	AffiliateCode string
	VisitorKey    string
	LandingPath   string
	Referrer      string
	ClientIP      string
	UserAgent     string
}

// AffiliateDashboard 推广用户中心数据
type AffiliateDashboard struct {
    WithdrawRequestIDSupported bool `json:"withdraw_request_id_supported,omitempty"`
    WithdrawRequestScope string `json:"withdraw_request_scope,omitempty"`
    WithdrawRequestScopeVersion int `json:"withdraw_request_scope_version,omitempty"`
	Opened              bool         `json:"opened"`
	AffiliateCode       string       `json:"affiliate_code"`
	PromotionPath       string       `json:"promotion_path"`
	ClickCount          int64        `json:"click_count"`
	ValidOrderCount     int64        `json:"valid_order_count"`
	ConversionRate      float64      `json:"conversion_rate"`
	PendingCommission   models.Money `json:"pending_commission"`
	AvailableCommission models.Money `json:"available_commission"`
	WithdrawnCommission models.Money `json:"withdrawn_commission"`
}

// AffiliateStats 推广统计数据
type AffiliateStats struct {
	ClickCount          int64
	ValidOrderCount     int64
	ConversionRate      float64
	PendingCommission   models.Money
	AvailableCommission models.Money
	WithdrawnCommission models.Money
}

// AffiliateWithdrawApplyInput 提现申请输入
type AffiliateWithdrawApplyInput struct {
    RequestID string
	Amount  decimal.Decimal
	Channel string
	Account string
}

// AffiliateAdminUserItem 后台推广用户列表项
type AffiliateAdminUserItem struct {
	Profile models.AffiliateProfile `json:"profile"`
	Stats   AffiliateStats          `json:"stats"`
}

// AffiliateAdminCommissionListFilter 后台佣金列表过滤
type AffiliateAdminCommissionListFilter struct {
	Page               int
	PageSize           int
	AffiliateProfileID uint
	OrderNo            string
	Status             string
	Keyword            string
}

// AffiliateAdminWithdrawListFilter 后台提现列表过滤
type AffiliateAdminWithdrawListFilter struct {
	Page               int
	PageSize           int
	AffiliateProfileID uint
	Status             string
	Keyword            string
}

// UpdateAffiliateProfileStatus 管理端更新返利用户状态
func (s *AffiliateService) UpdateAffiliateProfileStatus(profileID uint, rawStatus string) (*models.AffiliateProfile, error) {
	if profileID == 0 || s.repo == nil {
		return nil, ErrNotFound
	}
	nextStatus := strings.TrimSpace(rawStatus)
	if nextStatus != constants.AffiliateProfileStatusActive && nextStatus != constants.AffiliateProfileStatusDisabled {
		return nil, ErrAffiliateProfileStatusInvalid
	}

	profile, err := s.repo.GetProfileByID(profileID)
	if err != nil {
		return nil, err
	}
	if profile == nil {
		return nil, ErrNotFound
	}
	if strings.TrimSpace(profile.Status) == nextStatus {
		return profile, nil
	}
	if err := s.repo.UpdateProfileStatus(profileID, nextStatus, time.Now()); err != nil {
		return nil, err
	}
	return s.repo.GetProfileByID(profileID)
}

// BatchUpdateAffiliateProfileStatus 管理端批量更新返利用户状态
func (s *AffiliateService) BatchUpdateAffiliateProfileStatus(profileIDs []uint, rawStatus string) (int64, error) {
	if s.repo == nil {
		return 0, ErrNotFound
	}
	nextStatus := strings.TrimSpace(rawStatus)
	if nextStatus != constants.AffiliateProfileStatusActive && nextStatus != constants.AffiliateProfileStatusDisabled {
		return 0, ErrAffiliateProfileStatusInvalid
	}
	normalizedIDs := normalizeAffiliateProfileIDs(profileIDs)
	if len(normalizedIDs) == 0 {
		return 0, nil
	}
	return s.repo.BatchUpdateProfileStatus(normalizedIDs, nextStatus, time.Now())
}

// OpenAffiliate 为用户开通推广返利
func (s *AffiliateService) OpenAffiliate(userID uint) (*models.AffiliateProfile, error) {
    return s.openAffiliate(userID,nil)
}
func(s *AffiliateService)OpenChannelAffiliate(userID uint,scope *ChannelMutationScope)(*models.AffiliateProfile,error){
    if scope==nil{return nil,ErrChannelMutationAuthority}
    return s.openAffiliate(userID,scope)
}
func(s *AffiliateService)openAffiliate(userID uint,scope *ChannelMutationScope)(*models.AffiliateProfile,error){
    if userID==0{return nil,ErrUserDisabled}
    if s.repo==nil||s.userRepo==nil{return nil,ErrNotFound}
    setting,err:=s.settingService.GetAffiliateSetting()
    if err!=nil{return nil,err}
    if !setting.Enabled{return nil,ErrAffiliateDisabled}
    var result *models.AffiliateProfile
    err=s.repo.Transaction(func(tx *gorm.DB)error{
        if scope!=nil{if err:=guardChannelMutationTx(tx,scope,userID);err!=nil{return err}}
        var user models.User
        err:=tx.Clauses(clause.Locking{Strength:"UPDATE"}).Where("id = ?",userID).Take(&user).Error
        if errors.Is(err,gorm.ErrRecordNotFound){return ErrNotFound}
        if err!=nil{return err}
        if strings.TrimSpace(user.Status)!=constants.UserStatusActive{return ErrUserDisabled}
        setting,err:=s.settingService.getAffiliateSettingForMutation(tx)
        if err!=nil{return err}
        if !setting.Enabled{return ErrAffiliateDisabled}
        repoTx:=s.repo.WithTx(tx)
        existing,err:=repoTx.GetProfileByUserID(userID)
        if err!=nil{return err}
        if existing!=nil{result=existing;return nil}
        for i:=0;i<8;i++{
            code,err:=generateAffiliateCode();if err!=nil{return err}
            profile:=&models.AffiliateProfile{UserID:userID,AffiliateCode:code,Status:constants.AffiliateProfileStatusActive}
            // A collision on the random code does not poison the transaction.
            // An overlapping open for the same user returns the existing row.
            created:=tx.Clauses(clause.OnConflict{DoNothing:true}).Create(profile)
            if created.Error!=nil{return created.Error}
            if created.RowsAffected==1{
                result,err=repoTx.GetProfileByID(profile.ID);if err!=nil{return err}
                if result==nil{return ErrNotFound};return nil
            }
            result,err=repoTx.GetProfileByUserID(userID)
            if err!=nil{return err}
            if result!=nil{return nil}
        }
        return ErrAffiliateCodeInvalid
    })
    if err!=nil{return nil,err}
    return result,nil
}

// ResolveOrderAffiliateSnapshot 解析下单归因快照（最近30天最后一次有效点击优先）
func (s *AffiliateService) ResolveOrderAffiliateSnapshot(userID uint, rawCode, rawVisitorKey string) (*uint, string, error) {
	code := normalizeAffiliateCode(rawCode)
	visitorKey,validVisitor := normalizeAffiliateVisitorKey(rawVisitorKey)
    if !validVisitor{visitorKey=""}
	if s.repo == nil {
		return nil, "", nil
	}

	setting, err := s.settingService.GetAffiliateSetting()
	if err != nil {
		return nil, "", err
	}
	if !setting.Enabled {
		return nil, "", nil
	}

	if visitorKey != "" {
        now:=time.Now()
		profile, err := s.repo.GetLatestActiveProfileByVisitorKey(visitorKey, now.Add(-affiliateAttributionWindow),now)
		if err != nil {
			return nil, "", err
		}
		if profile != nil {
			if userID > 0 && profile.UserID == userID {
				return nil, "", nil
			}
			profileID := profile.ID
			return &profileID, profile.AffiliateCode, nil
		}
	}

	if code == "" {
		return nil, "", nil
	}

	profile, err := s.repo.GetProfileByCode(code)
	if err != nil {
		return nil, "", err
	}
	if profile == nil || strings.TrimSpace(profile.Status) != constants.AffiliateProfileStatusActive {
		return nil, "", nil
	}
	if userID > 0 && profile.UserID == userID {
		return nil, "", nil
	}

	profileID := profile.ID
	return &profileID, profile.AffiliateCode, nil
}

// TrackClick 记录推广点击
func (s *AffiliateService) TrackClick(input AffiliateTrackClickInput) error {
    if s.repo==nil{return nil}
    code:=normalizeAffiliateCode(input.AffiliateCode)
    if code==""{return nil}
    input,ok:=normalizeAffiliateClickInput(input)
    if !ok{return nil}
    initial,err:=s.settingService.GetAffiliateSetting()
    if err!=nil{return err}
    if !initial.Enabled{return nil}
    return s.repo.Transaction(func(tx *gorm.DB)error{
        // Tracking is optional and must not wait indefinitely for a lock.
        if tx.Dialector.Name()=="postgres"{if err:=tx.Exec("SET LOCAL lock_timeout = '2s'").Error;err!=nil{return err}}
        var profile models.AffiliateProfile
        err:=tx.Clauses(clause.Locking{Strength:"SHARE"}).Where("affiliate_code = ?",code).Take(&profile).Error
        if errors.Is(err,gorm.ErrRecordNotFound){return nil}
        if err!=nil{return err}
        if strings.TrimSpace(profile.Status)!=constants.AffiliateProfileStatusActive{return nil}
        setting,err:=s.settingService.getAffiliateSettingForMutation(tx)
        if err!=nil{return err}
        if !setting.Enabled{return nil}
        repo:=s.repo.WithTx(tx)
        if err:=lockAffiliateClickDedupe(tx,profile.ID,input.VisitorKey);err!=nil{return err}
        now:=time.Now()
        if input.VisitorKey!=""{
            duplicate,err:=repo.HasRecentClick(profile.ID,input.VisitorKey,input.LandingPath,now.Add(-affiliateClickDedupeWindow),now)
            if err!=nil{return err}
            if duplicate{return nil}
        }
        return repo.CreateClick(&models.AffiliateClick{AffiliateProfileID:profile.ID,VisitorKey:input.VisitorKey,LandingPath:input.LandingPath,Referrer:input.Referrer,ClientIP:input.ClientIP,UserAgent:input.UserAgent,CreatedAt:now})
    })
}

// HandleOrderPaid 处理订单支付成功后的佣金生成
func (s *AffiliateService) HandleOrderPaid(orderID uint) error {
	if orderID == 0 || s.repo == nil || s.orderRepo == nil {
		return nil
	}
	setting, err := s.settingService.GetAffiliateSetting()
	if err != nil {
		return err
	}
	if !setting.Enabled || setting.CommissionRate <= 0 {
		return nil
	}

    return s.orderRepo.Transaction(func(tx *gorm.DB)error{
        return s.issueOrderCommissionInTx(tx,orderID,s.settingService)
    })
}

// A paid order and its earned commission must be committed together. This
// reads current settings through the same transaction, not another DB
// connection or a post-commit task that can be lost on restart.
func(s *AffiliateService) HandleOrderPaidInTx(tx *gorm.DB,order *models.Order)error{
    if s==nil||order==nil||order.ID==0||s.repo==nil||s.orderRepo==nil{return nil}
    if tx==nil{return ErrOrderUpdateFailed}
    // Ordinary unattributed orders do not require any promotion read.
    // Split children inherit the canonical root attribution at creation.
    if (order.AffiliateProfileID==nil||*order.AffiliateProfileID==0)&&strings.TrimSpace(order.AffiliateCode)==""{return nil}
    settings:=NewSettingService(repository.NewSettingRepository(tx))
    setting,err:=settings.GetAffiliateSetting()
    if err!=nil{return err}
    if !setting.Enabled||setting.CommissionRate<=0{return nil}
    return s.issueOrderCommissionInTx(tx,order.ID,settings)
}

func(s *AffiliateService)issueOrderCommissionInTx(tx *gorm.DB,orderID uint,settings *SettingService)error{
        scoped:=*s
        scoped.repo=s.repo.WithTx(tx)
        if s.productRepo!=nil{scoped.productRepo=s.productRepo.WithTx(tx)}
        repo:=s.orderRepo.WithTx(tx)
        family,err:=lockOrderRefundFamily(repo,orderID)
        if errors.Is(err,ErrOrderStatusInvalid)||errors.Is(err,ErrOrderNotFound){return nil}
        if err!=nil{return err}
        order,err:=repo.GetByID(family.root.ID)
        if err!=nil{return err}
        if order==nil||order.PaidAt==nil||!affiliateCommissionEligibleStatus(order.Status){return nil}
        // A partially paid or inconsistent split must never mint a full
        // family commission. Historical child rows are retained for audit,
        // and block creating a second family-wide commission.
        for _,child:=range order.Children{
            if child.PaidAt==nil||(!affiliateCommissionEligibleStatus(child.Status)&&child.Status!=constants.OrderStatusRefunded){return nil}
            rows,err:=scoped.repo.ListCommissionsByOrder(child.ID,nil)
            if err!=nil{return err}
            for _,row:=range rows{if row.CommissionType==constants.AffiliateCommissionTypeOrder{return nil}}
        }
        if order.Status==constants.OrderStatusPartiallyRefunded&&family.refunded.IsZero(){return nil}
        total:=order.TotalAmount.Decimal.Round(2)
        remaining:=total.Sub(family.refunded).Round(2)
        if !total.IsPositive()||!remaining.IsPositive(){return nil}
	profile, err := scoped.resolveAffiliateProfileForOrder(order)
	if err != nil {
		return err
	}
	if profile == nil {
		return nil
	}
        // Revalidate the current promotion profile while locked; a stale
        // post-payment callback may not mint commission after disablement.
        var lockedProfile models.AffiliateProfile
        if err:=tx.Clauses(clause.Locking{Strength:"UPDATE"}).First(&lockedProfile,profile.ID).Error;errors.Is(err,gorm.ErrRecordNotFound){return nil}else if err!=nil{return err}
        if lockedProfile.UserID!=profile.UserID{return nil}
        if order.AffiliateProfileID==nil&&strings.TrimSpace(lockedProfile.AffiliateCode)!=strings.TrimSpace(profile.AffiliateCode){return nil}
        profile=&lockedProfile

	if strings.TrimSpace(profile.Status) != constants.AffiliateProfileStatusActive {
		return nil
	}
	if order.UserID > 0 && profile.UserID == order.UserID {
		return nil
	}

	commissionType := constants.AffiliateCommissionTypeOrder
	existing, err := scoped.repo.GetCommissionByOrderAndProfile(order.ID, profile.ID, commissionType)
	if err != nil {
		return err
	}
	if existing != nil {
		return nil
	}
    // Read policy after the profile lock (same lock order as withdrawal),
    // before issuing any new commission. Existing ledger rows are retained.
    setting,err:=settings.getAffiliateSettingForMutation(tx)
    if err!=nil{return err}
    if !setting.Enabled||setting.CommissionRate<=0{return nil}

	baseAmount, err := scoped.calculateCommissionBaseAmount(order)
	if err != nil {
		return err
	}
        // Refunds that committed before this delayed hook reduce the
        // initial base using the same family-principal proportion as a
        // subsequent refund. No historical ledger is reconstructed.
        baseAmount=baseAmount.Mul(remaining).Div(total).Round(2)
	if baseAmount.LessThanOrEqual(decimal.Zero) {
		return nil
	}
	rate := decimal.NewFromFloat(setting.CommissionRate).Round(2)
	commissionAmount := baseAmount.Mul(rate).Div(decimal.NewFromInt(100)).Round(2)
	if commissionAmount.LessThanOrEqual(decimal.Zero) {
		return nil
	}

	paidAt := time.Now()
	if order.PaidAt != nil {
		paidAt = *order.PaidAt
	}
	status := constants.AffiliateCommissionStatusPendingConfirm
	var confirmAt *time.Time
	var availableAt *time.Time
	if setting.ConfirmDays <= 0 {
		status = constants.AffiliateCommissionStatusAvailable
		availableAt = &paidAt
	} else {
		t := paidAt.Add(time.Duration(setting.ConfirmDays) * 24 * time.Hour)
		confirmAt = &t
	}

	commission := &models.AffiliateCommission{
		AffiliateProfileID: profile.ID,
		OrderID:            order.ID,
		CommissionType:     commissionType,
		BaseAmount:         models.NewMoneyFromDecimal(baseAmount),
		RatePercent:        models.NewMoneyFromDecimal(rate),
		CommissionAmount:   models.NewMoneyFromDecimal(commissionAmount),
		Status:             status,
		ConfirmAt:          confirmAt,
		AvailableAt:        availableAt,
	}
	return scoped.repo.CreateCommission(commission)
}

func affiliateCommissionEligibleStatus(status string)bool{
    switch status{
    case constants.OrderStatusPaid,constants.OrderStatusFulfilling,constants.OrderStatusPartiallyDelivered,constants.OrderStatusDelivered,constants.OrderStatusCompleted,constants.OrderStatusPartiallyRefunded:return true
    default:return false
    }
}

// ConfirmDueCommissions 将到期佣金转可提现
func (s *AffiliateService) ConfirmDueCommissions(now time.Time) error {
	if s.repo == nil {
		return nil
	}
	_, err := s.repo.MarkPendingCommissionsAvailable(now, now)
	return err
}

// HandleOrderCanceled 处理订单取消/退款后的佣金逆向
func (s *AffiliateService) HandleOrderCanceled(orderID uint, reason string) error {
	if s==nil||orderID == 0 || s.repo == nil {
		return nil
	}
    return s.repo.Transaction(func(tx *gorm.DB)error{
        return rejectAffiliateCommissionRows(s.repo.WithTx(tx),orderID,reason,time.Now())
    })
}

// Only exact eligible rows are locked, re-read and rejected. A concurrent
// withdrawal that has already reserved a row must never be undone.
func rejectAffiliateCommissionRows(repo repository.AffiliateRepository,orderID uint,reason string,now time.Time)error{
	rows, err := repo.ListCommissionsByOrderForUpdate(orderID, []string{
		constants.AffiliateCommissionStatusPendingConfirm,
		constants.AffiliateCommissionStatusAvailable,
	})
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	reasonText := strings.TrimSpace(reason)
	if reasonText == "" {
		reasonText = "order_canceled"
	}
	for i := range rows {
		item := rows[i]
		if item.WithdrawRequestID != nil {
			// 已进入提现流程，按业务规则不影响用户提现。
			continue
		}
		item.Status = constants.AffiliateCommissionStatusRejected
		item.InvalidReason = reasonText
		item.UpdatedAt = now
		if err := repo.UpdateCommission(&item); err != nil {
			return err
		}
	}
	return nil
}

// HandleOrderCanceledInTx rolls back outstanding commission authority in
// the same locked cancellation transaction. Historical payouts/reserved
// rows and unrelated siblings are not altered.
func(s *AffiliateService)HandleOrderCanceledInTx(tx *gorm.DB,order *models.Order,reason string,now time.Time)error{
    if s==nil||s.repo==nil||order==nil||order.ID==0{return nil}
    if tx==nil{return ErrOrderUpdateFailed}
    orders:=repository.NewOrderRepository(tx)
    current,err:=orders.GetByID(order.ID)
    if err!=nil{return err}
    if current==nil||current.Status!=constants.OrderStatusCanceled||current.UserID!=order.UserID{return ErrOrderStatusInvalid}
    ids:=map[uint]bool{current.ID:true}
    for _,child:=range current.Children{
        if child.Status==constants.OrderStatusCanceled{ids[child.ID]=true}
    }
    if current.ParentID!=nil{
        parent,err:=orders.GetByID(*current.ParentID)
        if err!=nil{return err}
        if parent==nil||parent.ParentID!=nil||parent.UserID!=current.UserID{return ErrOrderStatusInvalid}
        // The cancellation locks an unpaid parent. A legacy commission on
        // a never-paid root is not earned. Do not touch a genuinely paid
        // root solely because one pending leaf was canceled.
        if parent.Status==constants.OrderStatusCanceled||parent.PaidAt==nil{
            ids[parent.ID]=true
        }
        if parent.Status==constants.OrderStatusCanceled{
            for _,child:=range parent.Children{if child.Status==constants.OrderStatusCanceled{ids[child.ID]=true}}
        }
    }
    ordered:=make([]uint,0,len(ids));for id:=range ids{ordered=append(ordered,id)}
    sort.Slice(ordered,func(i,j int)bool{return ordered[i]<ordered[j]})
    repo:=s.repo.WithTx(tx)
    for _,id:=range ordered{if err:=rejectAffiliateCommissionRows(repo,id,reason,now);err!=nil{return err}}
    return nil
}

// HandleOrderRefundedTx 在事务内处理订单退款后的佣金回滚
func (s *AffiliateService) HandleOrderRefundedTx(
	tx *gorm.DB,
	order *models.Order,
	refundDelta decimal.Decimal,
	refundedBefore decimal.Decimal,
	reason string,
) error {
	if tx == nil || order == nil || order.ID == 0 || s.repo == nil {
		return nil
	}
    delta:=refundDelta.Round(2)
    if !delta.IsPositive(){return nil}
    repo:=repository.NewOrderRepository(tx)
    rootID:=order.ID;if order.ParentID!=nil{rootID=*order.ParentID}
    root,err:=repo.GetByID(rootID);if err!=nil{return err}
    if root==nil||root.ParentID!=nil||root.UserID!=order.UserID||root.Currency!=order.Currency{return ErrOrderStatusInvalid}
    after:=root.RefundedAmount.Decimal.Round(2)
    for _,child:=range root.Children{
        if child.ParentID==nil||*child.ParentID!=rootID||child.UserID!=root.UserID||child.Currency!=root.Currency{return ErrOrderStatusInvalid}
        after=after.Add(child.RefundedAmount.Decimal.Round(2))
    }
    before:=after.Sub(delta).Round(2)
    if before.IsNegative(){return ErrOrderStatusInvalid}
    // Current root and sibling amounts were updated under the refund
    // family lock; using a child's local principal for the root ledger
    // previously skipped or over-deducted the family commission.
    if err:=s.adjustAffiliateRefundCommission(tx,root.ID,root.TotalAmount.Decimal,delta,before,reason);err!=nil{return err}
    if order.ID!=root.ID{
        return s.adjustAffiliateRefundCommission(tx,order.ID,order.TotalAmount.Decimal,delta,refundedBefore,reason)
    }
    return nil
}

func(s *AffiliateService)adjustAffiliateRefundCommission(tx *gorm.DB,orderID uint,principal,refundDelta,refundedBefore decimal.Decimal,reason string)error{
	delta := refundDelta.Round(2)
	if delta.LessThanOrEqual(decimal.Zero) {
		return nil
	}
	totalAmount := principal.Round(2)
	if totalAmount.LessThanOrEqual(decimal.Zero) {
		return nil
	}
	before := refundedBefore.Round(2)
	if before.LessThan(decimal.Zero) {
		before = decimal.Zero
	}
	if before.GreaterThan(totalAmount) {
		before = totalAmount
	}
	remaining := totalAmount.Sub(before).Round(2)
	if remaining.LessThanOrEqual(decimal.Zero) {
		return nil
	}
	if delta.GreaterThan(remaining) {
		delta = remaining
	}

	repoTx := s.repo.WithTx(tx)
	rows, err := repoTx.ListCommissionsByOrderForUpdate(orderID, []string{
		constants.AffiliateCommissionStatusPendingConfirm,
		constants.AffiliateCommissionStatusAvailable,
	})
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	now := time.Now()
	reasonText := strings.TrimSpace(reason)
	if reasonText == "" {
		reasonText = "order_refunded"
	}
	for i := range rows {
		item := rows[i]
		if item.WithdrawRequestID != nil {
			// 已进入提现流程，按业务规则不影响用户提现。
			continue
		}

		currentCommission := item.CommissionAmount.Decimal.Round(2)
		if currentCommission.LessThanOrEqual(decimal.Zero) {
			item.Status = constants.AffiliateCommissionStatusRejected
			item.InvalidReason = reasonText
			item.ConfirmAt = nil
			item.AvailableAt = nil
			item.UpdatedAt = now
			if err := repoTx.UpdateCommission(&item); err != nil {
				return err
			}
			continue
		}

		// 按“本次退款金额 / 当前剩余未退款金额”比例扣减当前佣金，避免多次退款时重复放大扣减。
		deduct := currentCommission.Mul(delta).Div(remaining).Round(2)
		nextCommission := currentCommission.Sub(deduct).Round(2)
		if nextCommission.LessThan(decimal.Zero) {
			nextCommission = decimal.Zero
		}
		currentBase := item.BaseAmount.Decimal.Round(2)
		nextBase := currentBase
		if currentBase.GreaterThan(decimal.Zero) {
			baseDeduct := currentBase.Mul(delta).Div(remaining).Round(2)
			nextBase = currentBase.Sub(baseDeduct).Round(2)
			if nextBase.LessThan(decimal.Zero) {
				nextBase = decimal.Zero
			}
		}

		item.CommissionAmount = models.NewMoneyFromDecimal(nextCommission)
		item.BaseAmount = models.NewMoneyFromDecimal(nextBase)
		item.UpdatedAt = now
		if nextCommission.LessThanOrEqual(decimal.Zero) {
			item.Status = constants.AffiliateCommissionStatusRejected
			item.InvalidReason = reasonText
			item.ConfirmAt = nil
			item.AvailableAt = nil
		}
		if err := repoTx.UpdateCommission(&item); err != nil {
			return err
		}
	}
	return nil
}

// GetUserDashboard 获取用户返利中心数据
func (s *AffiliateService) GetUserDashboard(userID uint) (AffiliateDashboard, error) {
	dashboard := AffiliateDashboard{
		Opened:              false,
		PendingCommission:   models.NewMoneyFromDecimal(decimal.Zero),
		AvailableCommission: models.NewMoneyFromDecimal(decimal.Zero),
		WithdrawnCommission: models.NewMoneyFromDecimal(decimal.Zero),
	}
	if userID == 0 || s.repo == nil {
		return dashboard, nil
	}
	profile, err := s.repo.GetProfileByUserID(userID)
	if err != nil {
		return dashboard, err
	}
	if profile == nil {
		return dashboard, nil
	}

	stats, err := s.buildProfileStats(profile.ID)
	if err != nil {
		return dashboard, err
	}
	dashboard.Opened = true
    dashboard.WithdrawRequestIDSupported=true
    dashboard.WithdrawRequestScope=affiliateWithdrawScope(userID)
    dashboard.WithdrawRequestScopeVersion=2
	dashboard.AffiliateCode = profile.AffiliateCode
	dashboard.PromotionPath = "/?aff=" + profile.AffiliateCode
	dashboard.ClickCount = stats.ClickCount
	dashboard.ValidOrderCount = stats.ValidOrderCount
	dashboard.ConversionRate = stats.ConversionRate
	dashboard.PendingCommission = stats.PendingCommission
	dashboard.AvailableCommission = stats.AvailableCommission
	dashboard.WithdrawnCommission = stats.WithdrawnCommission
	return dashboard, nil
}

// ListUserCommissions 查询用户佣金记录
func (s *AffiliateService) ListUserCommissions(userID uint, page, pageSize int, status string) ([]models.AffiliateCommission, int64, error) {
	if userID == 0 || s.repo == nil {
		return []models.AffiliateCommission{}, 0, nil
	}
	profile, err := s.repo.GetProfileByUserID(userID)
	if err != nil {
		return nil, 0, err
	}
	if profile == nil {
		return []models.AffiliateCommission{}, 0, nil
	}
	return s.repo.ListCommissions(repository.AffiliateCommissionListFilter{
		Page:               page,
		PageSize:           pageSize,
		AffiliateProfileID: profile.ID,
		Status:             strings.TrimSpace(status),
	})
}

// ListUserWithdraws 查询用户提现记录
func (s *AffiliateService) ListUserWithdraws(userID uint, page, pageSize int, status string) ([]models.AffiliateWithdrawRequest, int64, error) {
	if userID == 0 || s.repo == nil {
		return []models.AffiliateWithdrawRequest{}, 0, nil
	}
	profile, err := s.repo.GetProfileByUserID(userID)
	if err != nil {
		return nil, 0, err
	}
	if profile == nil {
		return []models.AffiliateWithdrawRequest{}, 0, nil
	}
	return s.repo.ListWithdraws(repository.AffiliateWithdrawListFilter{
		Page:               page,
		PageSize:           pageSize,
		AffiliateProfileID: profile.ID,
		Status:             strings.TrimSpace(status),
	})
}

// ApplyWithdraw 用户提交提现申请
func (s *AffiliateService) ApplyWithdraw(userID uint, input AffiliateWithdrawApplyInput) (*models.AffiliateWithdrawRequest, error) {
    return s.applyWithdraw(userID,input,nil)
}

// ApplyChannelWithdraw binds the authenticated channel authority to the
// commission reservation transaction. A normal storefront request remains
// on the existing user-authenticated path.
func (s *AffiliateService) ApplyChannelWithdraw(userID uint,input AffiliateWithdrawApplyInput,scope *ChannelMutationScope)(*models.AffiliateWithdrawRequest,error){
    if scope==nil{return nil,ErrChannelMutationAuthority}
    return s.applyWithdraw(userID,input,scope)
}

func (s *AffiliateService) applyWithdraw(userID uint,input AffiliateWithdrawApplyInput,scope *ChannelMutationScope)(*models.AffiliateWithdrawRequest,error){
	if userID == 0 || s.repo == nil {
		return nil, ErrAffiliateNotOpened
	}
    amount,err:=boundedAffiliateWithdrawalAmount(input.Amount)
    if err!=nil{return nil,err}
    channel:=strings.TrimSpace(input.Channel)
    account:=strings.TrimSpace(input.Account)
    if err:=ValidateAffiliateWithdrawalPayoutFields(channel,account);err!=nil{return nil,err}
    meta,err:=newAffiliateWithdrawIdentity(userID,input.RequestID,amount,channel,account)
    if err!=nil{return nil,err}
    validate:=func(setting AffiliateSetting,settingErr error)error{
        if settingErr!=nil{return settingErr}
        if !setting.Enabled{return ErrAffiliateDisabled}
        minAmount:=decimal.NewFromFloat(setting.MinWithdrawAmount).Round(2)
        if !amount.IsPositive()||amount.LessThan(minAmount){return ErrAffiliateWithdrawAmountInvalid}
        if channel==""||account==""||(len(setting.WithdrawChannels)>0&&!containsWithdrawChannel(setting.WithdrawChannels,channel)){return ErrAffiliateWithdrawChannelInvalid}
        return nil
    }
    // Preserve the legacy validation contract for callers without an ID.
    // A keyed exact replay is read-only and can be resolved after a policy
    // change or a terminal review without reserving new funds.
    if meta==nil{if err:=validate(s.settingService.GetAffiliateSetting());err!=nil{return nil,err}}
    var createdID uint
    var replayed bool
    err=s.repo.Transaction(func(tx *gorm.DB)error{
        if scope!=nil{if err:=guardChannelMutationTx(tx,scope,userID);err!=nil{return err}}
        repoTx:=s.repo.WithTx(tx)
        // Lock the current affiliate profile before reserving commissions;
        // concurrent disable/review cannot silently race the reservation.
        var profile models.AffiliateProfile
        err:=tx.Clauses(clause.Locking{Strength:"UPDATE"}).Where("user_id = ?",userID).Take(&profile).Error
        if errors.Is(err,gorm.ErrRecordNotFound){return ErrAffiliateNotOpened}
        if err!=nil{return err}
        if meta!=nil{
            replay,err:=lookupAffiliateWithdrawReplay(tx,meta,profile.ID)
            if err!=nil{return err}
            if replay!=nil{createdID=replay.ID;replayed=true;return nil}
        }
        // A new reservation must use current policy rather than the
        // pre-transaction snapshot. Existing keyed replays remain read-only.
        if err:=validate(s.settingService.getAffiliateSettingForMutation(tx));err!=nil{return err}
        if strings.TrimSpace(profile.Status)!=constants.AffiliateProfileStatusActive{return ErrAffiliateNotOpened}
        // A request must not promote other accounts' due commissions, or
        // mutate even its own before authentication/transaction succeeds.
        at:=time.Now()
        if err:=tx.Model(&models.AffiliateCommission{}).Where("affiliate_profile_id = ? AND status = ? AND confirm_at IS NOT NULL AND confirm_at <= ? AND withdraw_request_id IS NULL",profile.ID,constants.AffiliateCommissionStatusPendingConfirm,at).Updates(map[string]interface{}{"status":constants.AffiliateCommissionStatusAvailable,"available_at":at,"updated_at":at}).Error;err!=nil{return err}

		commissions, err := repoTx.ListAvailableCommissionsForUpdate(profile.ID)
		if err != nil {
			return err
		}

		remaining := amount
		selectedIDs := make([]uint, 0)
		now := time.Now()
		for _, commission := range commissions {
			if remaining.LessThanOrEqual(decimal.Zero) {
				break
			}
			rowAmount := commission.CommissionAmount.Decimal.Round(2)
			if rowAmount.LessThanOrEqual(decimal.Zero) {
				continue
			}
			if rowAmount.LessThanOrEqual(remaining) {
				selectedIDs = append(selectedIDs, commission.ID)
				remaining = remaining.Sub(rowAmount).Round(2)
				continue
			}

			// 最后一条记录金额大于申请剩余金额时，拆分记录避免超额冻结。
			boundAmount := remaining.Round(2)
			remainAmount := rowAmount.Sub(boundAmount).Round(2)
            // Both split rows represent portions of the original ledger.
            // Keep their bases additive, assigning rounding remainder to
            // the unreserved part instead of duplicating the entire base.
            base:=commission.BaseAmount.Decimal.Round(2)
            if base.IsNegative(){return ErrAffiliateWithdrawStatusInvalid}
            boundBase:=base.Mul(boundAmount).Div(rowAmount).Round(2)
            remainBase:=base.Sub(boundBase).Round(2)
            commission.BaseAmount=models.NewMoneyFromDecimal(boundBase)
			commission.CommissionAmount = models.NewMoneyFromDecimal(boundAmount)
			commission.UpdatedAt = now
			if err := repoTx.UpdateCommission(&commission); err != nil {
				return err
			}

			remainCommission := commission
			remainCommission.ID = 0
			remainCommission.CommissionType = buildSplitCommissionType(commission.ID)
			remainCommission.CommissionAmount = models.NewMoneyFromDecimal(remainAmount)
            remainCommission.BaseAmount=models.NewMoneyFromDecimal(remainBase)
			remainCommission.WithdrawRequestID = nil
			remainCommission.Status = constants.AffiliateCommissionStatusAvailable
			remainCommission.InvalidReason = ""
			remainCommission.CreatedAt = now
			remainCommission.UpdatedAt = now
			if err := repoTx.CreateCommission(&remainCommission); err != nil {
				return err
			}

			selectedIDs = append(selectedIDs, commission.ID)
			remaining = decimal.Zero
			break
		}
		if remaining.GreaterThan(decimal.Zero) {
			return ErrAffiliateWithdrawInsufficient
		}

		req := &models.AffiliateWithdrawRequest{
			AffiliateProfileID: profile.ID,
			Amount:             models.NewMoneyFromDecimal(amount),
			Channel:            channel,
			Account:            account,
			Status:             constants.AffiliateWithdrawStatusPendingReview,
			CreatedAt:          now,
			UpdatedAt:          now,
		}
        if meta!=nil{req.RequestKey=&meta.key;req.RequestDigest=meta.digest}
        if err:=repoTx.CreateWithdraw(req);err!=nil{
            if meta!=nil&&isUniqueViolation(err){return ErrAffiliateWithdrawRequestConflict}
            return err
        }
		if err := repoTx.BatchUpdateCommissions(selectedIDs, map[string]interface{}{
			"withdraw_request_id": req.ID,
			"updated_at":          now,
		}); err != nil {
			return err
		}
		createdID = req.ID
		return nil
	})
	if err != nil {
		return nil, err
	}
    row,err:=s.repo.GetWithdrawByID(createdID)
    if err!=nil{return nil,err}
    if row==nil{return nil,ErrNotFound}
    if meta!=nil{row.RequestID=meta.id;row.RequestReplay=replayed}
    return row,nil
}

// ReviewWithdraw 管理端审核提现申请
func (s *AffiliateService) ReviewWithdraw(adminID, withdrawID uint, action, rejectReason string) (*models.AffiliateWithdrawRequest, error) {
    if adminID==0{return nil,ErrAffiliateWithdrawStatusInvalid}
	if withdrawID == 0 || s.repo == nil {
		return nil, ErrNotFound
	}
	act := strings.ToLower(strings.TrimSpace(action))
	if act != constants.AffiliateWithdrawActionReject && act != constants.AffiliateWithdrawActionPay {
		return nil, ErrAffiliateWithdrawStatusInvalid
	}
	rejectReason = strings.TrimSpace(rejectReason)

	err := s.repo.Transaction(func(tx *gorm.DB) error {
		repoTx := s.repo.WithTx(tx)
		req, err := repoTx.GetWithdrawByIDForUpdate(withdrawID)
		if err != nil {
			return err
		}
		if req == nil {
			return ErrNotFound
		}
		if req.Status != constants.AffiliateWithdrawStatusPendingReview {
			return ErrAffiliateWithdrawStatusInvalid
		}

		commissions, err := repoTx.ListCommissionsByWithdrawIDForUpdate(withdrawID)
		if err != nil {
			return err
		}
        // A pending request is not evidence of a corresponding payout
        // ledger. Verify all locked reserved rows before either marking paid
        // or releasing them; missing, wrong-owner or already-settled rows
        // must not be silently changed.
        ids:=make([]uint,0,len(commissions))
        seen:=map[uint]bool{}
        amount:=decimal.Zero
        for _,commission:=range commissions{
            value:=commission.CommissionAmount.Decimal.Round(2)
            if commission.ID==0||seen[commission.ID]||commission.OrderID==0||commission.AffiliateProfileID!=req.AffiliateProfileID||
                commission.WithdrawRequestID==nil||*commission.WithdrawRequestID!=req.ID||
                commission.Status!=constants.AffiliateCommissionStatusAvailable||!value.IsPositive(){return ErrAffiliateWithdrawStatusInvalid}
            seen[commission.ID]=true
            ids=append(ids,commission.ID)
            amount=amount.Add(value)
        }
        if req.AffiliateProfileID==0||len(ids)==0||!req.Amount.Decimal.Round(2).IsPositive()||!amount.Equal(req.Amount.Decimal.Round(2)){return ErrAffiliateWithdrawStatusInvalid}

		now := time.Now()
		req.ProcessedBy = &adminID
		req.ProcessedAt = &now
		req.UpdatedAt = now
		if act == constants.AffiliateWithdrawActionReject {
			req.Status = constants.AffiliateWithdrawStatusRejected
			req.RejectReason = rejectReason
			if err := repoTx.BatchUpdateCommissions(ids, map[string]interface{}{
				"withdraw_request_id": nil,
				"updated_at":          now,
			}); err != nil {
				return err
			}
		} else {
			req.Status = constants.AffiliateWithdrawStatusPaid
			req.RejectReason = ""
			if err := repoTx.BatchUpdateCommissions(ids, map[string]interface{}{
				"status":     constants.AffiliateCommissionStatusWithdrawn,
				"updated_at": now,
			}); err != nil {
				return err
			}
		}
		return repoTx.UpdateWithdraw(req)
	})
	if err != nil {
		return nil, err
	}
	return s.repo.GetWithdrawByID(withdrawID)
}

// ListAdminUsers 后台查询推广用户列表
func (s *AffiliateService) ListAdminUsers(filter repository.AffiliateProfileListFilter) ([]AffiliateAdminUserItem, int64, error) {
	if s.repo == nil {
		return []AffiliateAdminUserItem{}, 0, nil
	}
	rows, total, err := s.repo.ListProfiles(filter)
	if err != nil {
		return nil, 0, err
	}
	profileIDs := make([]uint, 0, len(rows))
	for _, row := range rows {
		if row.ID == 0 {
			continue
		}
		profileIDs = append(profileIDs, row.ID)
	}
	statsMap, err := s.repo.GetProfileStatsBatch(profileIDs)
	if err != nil {
		return nil, 0, err
	}
	result := make([]AffiliateAdminUserItem, 0, len(rows))
	for _, row := range rows {
		agg := statsMap[row.ID]
		stats := AffiliateStats{
			ClickCount:          agg.ClickCount,
			ValidOrderCount:     agg.ValidOrderCount,
			ConversionRate:      calcAffiliateConversion(agg.ValidOrderCount, agg.ClickCount),
			PendingCommission:   models.NewMoneyFromDecimal(agg.PendingCommission.Round(2)),
			AvailableCommission: models.NewMoneyFromDecimal(agg.AvailableCommission.Round(2)),
			WithdrawnCommission: models.NewMoneyFromDecimal(agg.WithdrawnCommission.Round(2)),
		}
		result = append(result, AffiliateAdminUserItem{
			Profile: row,
			Stats:   stats,
		})
	}
	return result, total, nil
}

// ListAdminCommissions 后台查询佣金记录
func (s *AffiliateService) ListAdminCommissions(filter AffiliateAdminCommissionListFilter) ([]models.AffiliateCommission, int64, error) {
	if s.repo == nil {
		return []models.AffiliateCommission{}, 0, nil
	}
	return s.repo.ListCommissions(repository.AffiliateCommissionListFilter{
		Page:               filter.Page,
		PageSize:           filter.PageSize,
		AffiliateProfileID: filter.AffiliateProfileID,
		OrderNo:            strings.TrimSpace(filter.OrderNo),
		Status:             strings.TrimSpace(filter.Status),
		Keyword:            strings.TrimSpace(filter.Keyword),
	})
}

// ListAdminWithdraws 后台查询提现申请
func (s *AffiliateService) ListAdminWithdraws(filter AffiliateAdminWithdrawListFilter) ([]models.AffiliateWithdrawRequest, int64, error) {
	if s.repo == nil {
		return []models.AffiliateWithdrawRequest{}, 0, nil
	}
	return s.repo.ListWithdraws(repository.AffiliateWithdrawListFilter{
		Page:               filter.Page,
		PageSize:           filter.PageSize,
		AffiliateProfileID: filter.AffiliateProfileID,
		Status:             strings.TrimSpace(filter.Status),
		Keyword:            strings.TrimSpace(filter.Keyword),
	})
}

func (s *AffiliateService) resolveAffiliateProfileForOrder(order *models.Order) (*models.AffiliateProfile, error) {
	if order == nil || s.repo == nil {
		return nil, nil
	}
	if order.AffiliateProfileID != nil && *order.AffiliateProfileID > 0 {
		return s.repo.GetProfileByID(*order.AffiliateProfileID)
	}
	if strings.TrimSpace(order.AffiliateCode) != "" {
		return s.repo.GetProfileByCode(order.AffiliateCode)
	}
	return nil, nil
}

func (s *AffiliateService) calculateCommissionBaseAmount(order *models.Order) (decimal.Decimal, error) {
	if order == nil || s.productRepo == nil {
		return decimal.Zero, nil
	}
	productIDs := collectAffiliateProductIDs(order)
	if len(productIDs) == 0 {
		return decimal.Zero, nil
	}
	products, err := s.productRepo.ListByIDs(productIDs)
	if err != nil {
		return decimal.Zero, err
	}
	productMap := make(map[uint]models.Product, len(products))
	for _, product := range products {
		productMap[product.ID] = product
	}

	targetOrders := order.Children
	if len(targetOrders) == 0 {
		targetOrders = []models.Order{*order}
	}

	total := decimal.Zero
	for _, current := range targetOrders {
		for _, item := range current.Items {
			product, ok := productMap[item.ProductID]
			if !ok || !product.IsAffiliateEnabled {
				continue
			}
			payable := item.TotalPrice.Decimal.Sub(item.CouponDiscount.Decimal).Round(2)
			if payable.LessThan(decimal.Zero) {
				payable = decimal.Zero
			}
			total = total.Add(payable).Round(2)
		}
	}
	return total, nil
}

func collectAffiliateProductIDs(order *models.Order) []uint {
	if order == nil {
		return nil
	}
	ids := make([]uint, 0)
	seen := make(map[uint]struct{})
	appendItem := func(item models.OrderItem) {
		if item.ProductID == 0 {
			return
		}
		if _, ok := seen[item.ProductID]; ok {
			return
		}
		seen[item.ProductID] = struct{}{}
		ids = append(ids, item.ProductID)
	}
	for _, item := range order.Items {
		appendItem(item)
	}
	for _, child := range order.Children {
		for _, item := range child.Items {
			appendItem(item)
		}
	}
	return ids
}

func (s *AffiliateService) buildProfileStats(profileID uint) (AffiliateStats, error) {
	stats := AffiliateStats{
		PendingCommission:   models.NewMoneyFromDecimal(decimal.Zero),
		AvailableCommission: models.NewMoneyFromDecimal(decimal.Zero),
		WithdrawnCommission: models.NewMoneyFromDecimal(decimal.Zero),
	}
	if profileID == 0 || s.repo == nil {
		return stats, nil
	}
	clickCount, err := s.repo.CountClicksByProfile(profileID)
	if err != nil {
		return stats, err
	}
	validOrders, err := s.repo.CountValidOrdersByProfile(profileID)
	if err != nil {
		return stats, err
	}
	pendingAmount, err := s.repo.SumCommissionByProfile(profileID, []string{
		constants.AffiliateCommissionStatusPendingConfirm,
	}, false)
	if err != nil {
		return stats, err
	}
	availableAmount, err := s.repo.SumCommissionByProfile(profileID, []string{
		constants.AffiliateCommissionStatusAvailable,
	}, true)
	if err != nil {
		return stats, err
	}
	withdrawnAmount, err := s.repo.SumCommissionByProfile(profileID, []string{
		constants.AffiliateCommissionStatusWithdrawn,
	}, false)
	if err != nil {
		return stats, err
	}

	stats.ClickCount = clickCount
	stats.ValidOrderCount = validOrders
	stats.ConversionRate = calcAffiliateConversion(validOrders, clickCount)
	stats.PendingCommission = models.NewMoneyFromDecimal(pendingAmount)
	stats.AvailableCommission = models.NewMoneyFromDecimal(availableAmount)
	stats.WithdrawnCommission = models.NewMoneyFromDecimal(withdrawnAmount)
	return stats, nil
}

func calcAffiliateConversion(validOrders, clicks int64) float64 {
	if clicks <= 0 || validOrders <= 0 {
		return 0
	}
	value := (float64(validOrders) / float64(clicks)) * 100
	return math.Round(value*100) / 100
}

func containsWithdrawChannel(channels []string, channel string) bool {
	target := strings.ToLower(strings.TrimSpace(channel))
	if target == "" {
		return false
	}
	for _, item := range channels {
		if strings.ToLower(strings.TrimSpace(item)) == target {
			return true
		}
	}
	return false
}

func normalizeAffiliateProfileIDs(ids []uint) []uint {
	if len(ids) == 0 {
		return []uint{}
	}
	seen := make(map[uint]struct{}, len(ids))
	result := make([]uint, 0, len(ids))
	for _, id := range ids {
		if id == 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		result = append(result, id)
	}
	return result
}

func generateAffiliateCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	var builder strings.Builder
	builder.Grow(affiliateCodeLength)
	max := big.NewInt(int64(len(alphabet)))
	for i := 0; i < affiliateCodeLength; i++ {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		builder.WriteByte(alphabet[n.Int64()])
	}
	return builder.String(), nil
}

func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "duplicate")
}

func buildSplitCommissionType(sourceID uint) string {
	suffix := strconv.FormatInt(time.Now().UnixNano()%1000000, 10)
	base := affiliateSplitTypePrefix + strconv.FormatUint(uint64(sourceID), 36)
	result := base + suffix
	if len(result) > 20 {
		return result[:20]
	}
	return result
}
