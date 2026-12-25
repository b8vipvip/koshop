package service

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/logger"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/queue"
	"github.com/dujiao-next/internal/repository"

	"gorm.io/gorm"
)

// FulfillmentService 交付服务
type FulfillmentService struct {
	orderRepo             repository.OrderRepository
	fulfillmentRepo       repository.FulfillmentRepository
	secretRepo            repository.CardSecretRepository
	queueClient           *queue.Client
	settingService        *SettingService
	defaultEmailConfig    config.EmailConfig
	downstreamCallbackSvc *DownstreamCallbackService
	userOAuthIdentityRepo repository.UserOAuthIdentityRepository
}

// SetDownstreamCallbackService 设置下游回调服务（解决循环依赖）
func (s *FulfillmentService) SetDownstreamCallbackService(svc *DownstreamCallbackService) {
	s.downstreamCallbackSvc = svc
}

// NewFulfillmentService 创建交付服务
func NewFulfillmentService(
	orderRepo repository.OrderRepository,
	fulfillmentRepo repository.FulfillmentRepository,
	secretRepo repository.CardSecretRepository,
	queueClient *queue.Client,
	settingService *SettingService,
	defaultEmailConfig config.EmailConfig,
	userOAuthIdentityRepo repository.UserOAuthIdentityRepository,
) *FulfillmentService {
	return &FulfillmentService{
		orderRepo:             orderRepo,
		fulfillmentRepo:       fulfillmentRepo,
		secretRepo:            secretRepo,
		queueClient:           queueClient,
		settingService:        settingService,
		defaultEmailConfig:    defaultEmailConfig,
		userOAuthIdentityRepo: userOAuthIdentityRepo,
	}
}

// CreateManualInput 创建人工交付输入
type CreateManualInput struct {
	OrderID      uint
	AdminID      uint
	Payload      string
	DeliveryData models.JSON
	DeliveredAt  *time.Time
}

// lockFulfillmentOrder serializes fulfillment with order cancellation, payment
// and refund paths. Lock the root before the child and reload current items;
// an old paid snapshot must never authorize consuming inventory or delivery.
func lockFulfillmentOrder(repo *repository.GormOrderRepository, snapshot *models.Order, auto bool) (*models.Order,error) {
    if snapshot==nil{return nil,ErrOrderNotFound}
    if snapshot.ParentID!=nil{
        parent,err:=repo.GetByIDForUpdate(*snapshot.ParentID)
        if err!=nil{return nil,ErrOrderFetchFailed}
        if parent==nil||parent.ParentID!=nil||parent.UserID!=snapshot.UserID{return nil,ErrOrderStatusInvalid}
        switch parent.Status{
        case constants.OrderStatusPaid,constants.OrderStatusFulfilling,constants.OrderStatusPartiallyDelivered,constants.OrderStatusPartiallyRefunded:
        default:return nil,ErrOrderStatusInvalid
        }
    }
    current,err:=repo.GetByIDForUpdateWithChildren(snapshot.ID)
    if err!=nil{return nil,ErrOrderFetchFailed}
    if current==nil{return nil,ErrOrderNotFound}
    if current.OrderNo!=snapshot.OrderNo||current.UserID!=snapshot.UserID||
        (snapshot.ParentID==nil)!=(current.ParentID==nil)||
        (snapshot.ParentID!=nil&&*snapshot.ParentID!=*current.ParentID){return nil,ErrOrderStatusInvalid}
    if current.ParentID==nil&&len(current.Children)>0{return nil,ErrFulfillmentInvalid}
    if auto{
        if current.Status!=constants.OrderStatusPaid{return nil,ErrOrderStatusInvalid}
        if len(current.Items)==0{return nil,ErrFulfillmentInvalid}
        for _,item:=range current.Items{
            if strings.TrimSpace(item.FulfillmentType)!=constants.FulfillmentTypeAuto{return nil,ErrFulfillmentNotAuto}
        }
    }else if current.Status!=constants.OrderStatusPaid&&current.Status!=constants.OrderStatusFulfilling{
        return nil,ErrOrderStatusInvalid
    }
    return current,nil
}

// CreateManual 创建人工交付
func (s *FulfillmentService) CreateManual(input CreateManualInput) (*models.Fulfillment, error) {
	if input.OrderID == 0 || input.AdminID == 0 {
		return nil, ErrFulfillmentInvalid
	}
	payload := strings.TrimSpace(input.Payload)
	deliveryData := normalizeManualDeliveryData(input.DeliveryData)
	if payload == "" && len(deliveryData) == 0 {
		return nil, ErrFulfillmentInvalid
	}
	if payload == "" {
		payload = buildManualDeliveryPayload(deliveryData)
	}
	ftype := constants.FulfillmentTypeManual

	order, err := s.orderRepo.GetByID(input.OrderID)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrOrderNotFound
	}
	if order.ParentID == nil && len(order.Children) > 0 {
		return nil, ErrFulfillmentInvalid
	}
	if order.Status != constants.OrderStatusPaid && order.Status != constants.OrderStatusFulfilling {
		return nil, ErrOrderStatusInvalid
	}

	now := time.Now()
	deliveredAt := input.DeliveredAt
	if deliveredAt == nil {
		deliveredAt = &now
	}

	var created *models.Fulfillment
    var parentStatus string
	err = s.orderRepo.Transaction(func(tx *gorm.DB) error {
        txRepo:=s.orderRepo.WithTx(tx)
        current,err:=lockFulfillmentOrder(txRepo,order,false)
        if err!=nil{return err}
        order=current
		if _, found, err := s.fulfillmentRepo.WithTx(tx).FindByOrderIDForUpdate(input.OrderID); err != nil {
			return err
		} else if found {
			return ErrFulfillmentExists
		}

		fulfillment := &models.Fulfillment{
			OrderID:       input.OrderID,
			Type:          ftype,
			Status:        constants.FulfillmentStatusDelivered,
			Payload:       payload,
			LogisticsJSON: deliveryData,
			DeliveredBy:   &input.AdminID,
			DeliveredAt:   deliveredAt,
			CreatedAt:     now,
			UpdatedAt:     now,
		}

		if err := s.fulfillmentRepo.WithTx(tx).Create(fulfillment); err != nil {
			return ErrFulfillmentCreateFailed
		}
		if err := s.orderRepo.WithTx(tx).UpdateFields(order.ID, map[string]interface{}{
			"status":     constants.OrderStatusDelivered,
			"updated_at": now,
		}); err != nil {
			return ErrOrderUpdateFailed
		}
        if order.ParentID!=nil{
            var syncErr error
            parentStatus,syncErr=syncParentStatus(txRepo,*order.ParentID,now)
            if syncErr!=nil{return ErrOrderUpdateFailed}
        }
        if s.downstreamCallbackSvc!=nil{
            if err:=s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,order.ID,now);err!=nil{return err}
            if order.ParentID!=nil{
                if err:=s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,*order.ParentID,now);err!=nil{return err}
            }
        }
		created = fulfillment
		return nil
	})
	if err != nil {
		if errors.Is(err, ErrFulfillmentExists) {
			return nil, ErrFulfillmentExists
		}
		if errors.Is(err, ErrOrderUpdateFailed) {
			return nil, ErrOrderUpdateFailed
		}
        if errors.Is(err,ErrOrderStatusInvalid)||errors.Is(err,ErrOrderNotFound)||errors.Is(err,ErrOrderFetchFailed)||errors.Is(err,ErrFulfillmentInvalid){return nil,err}
		return nil, ErrFulfillmentCreateFailed
	}
	if s.queueClient != nil {
		if order.ParentID != nil {
            status:=parentStatus
            if status==""{status=constants.OrderStatusDelivered}
            if _,err:=enqueueOrderStatusEmailTaskIfEligible(s.orderRepo,s.queueClient,s.settingService,s.defaultEmailConfig,*order.ParentID,status);err!=nil{
                logger.Warnw("fulfillment_enqueue_status_email_failed","order_id",order.ID,"target_order_id",*order.ParentID,"status",status,"error",err)
            }
		} else {
			if _, err := enqueueOrderStatusEmailTaskIfEligible(s.orderRepo, s.queueClient, s.settingService, s.defaultEmailConfig, input.OrderID, constants.OrderStatusDelivered); err != nil {
				logger.Warnw("fulfillment_enqueue_status_email_failed",
					"order_id", order.ID,
					"target_order_id", input.OrderID,
					"status", constants.OrderStatusDelivered,
					"error", err,
				)
			}
		}
	}
	// Telegram 通知：交付完成后推送给用户
	notifyOrderID := input.OrderID
	if order.ParentID != nil {
		notifyOrderID = *order.ParentID
	}
	go s.NotifyBotOrderFulfilled(order.UserID, notifyOrderID)
	// B 侧：人工交付完成后触发下游回调
	if s.downstreamCallbackSvc != nil {
		s.downstreamCallbackSvc.EnqueueCallback(input.OrderID)
        if order.ParentID!=nil{s.downstreamCallbackSvc.EnqueueCallback(*order.ParentID)}
	}
	return created, nil
}

// CreateAuto 自动交付
func (s *FulfillmentService) CreateAuto(orderID uint) (*models.Fulfillment, error) {
	if orderID == 0 {
		return nil, ErrFulfillmentInvalid
	}

	order, err := s.orderRepo.GetByID(orderID)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrOrderNotFound
	}
	if order.ParentID == nil && len(order.Children) > 0 {
		return nil, ErrFulfillmentInvalid
	}
	if order.Status != constants.OrderStatusPaid {
		return nil, ErrOrderStatusInvalid
	}
	if len(order.Items) == 0 {
		return nil, ErrFulfillmentInvalid
	}

	for _, item := range order.Items {
		if strings.TrimSpace(item.FulfillmentType) != constants.FulfillmentTypeAuto {
			return nil, ErrFulfillmentNotAuto
		}
	}

	now := time.Now()
	var fulfillment *models.Fulfillment
    var parentStatus string
	err = s.orderRepo.Transaction(func(tx *gorm.DB) error {
        txRepo:=s.orderRepo.WithTx(tx)
        current,err:=lockFulfillmentOrder(txRepo,order,true)
        if err!=nil{return err}
        order=current
		if _, found, err := s.fulfillmentRepo.WithTx(tx).FindByOrderIDForUpdate(orderID); err != nil {
			return err
		} else if found {
			return ErrFulfillmentExists
		}

		if s.secretRepo == nil {
			return ErrFulfillmentCreateFailed
		}
		secretRepo := s.secretRepo.WithTx(tx)
		reservedRows, err := secretRepo.ListByOrderAndStatus(orderID, models.CardSecretStatusReserved)
		if err != nil {
			return err
		}
		reservedByKey := make(map[string][]models.CardSecret)
		for _, reserved := range reservedRows {
			key := buildOrderItemKey(reserved.ProductID, reserved.SKUID)
			reservedByKey[key] = append(reservedByKey[key], reserved)
		}
		var secrets []models.CardSecret
		for _, item := range order.Items {
			if item.ProductID == 0 || item.Quantity <= 0 {
				return ErrFulfillmentInvalid
			}
			key := buildOrderItemKey(item.ProductID, item.SKUID)
			cachedReserved := reservedByKey[key]
			selected := make([]models.CardSecret, 0, item.Quantity)
			if len(cachedReserved) > 0 {
				take := item.Quantity
				if len(cachedReserved) < take {
					take = len(cachedReserved)
				}
				selected = append(selected, cachedReserved[:take]...)
				reservedByKey[key] = cachedReserved[take:]
			}

			if len(selected) < item.Quantity {
				need := item.Quantity - len(selected)
				availableRows, err := secretRepo.ListAvailableByProduct(item.ProductID, item.SKUID, need)
				if err != nil {
					return err
				}
				selected = append(selected, availableRows...)
			}
			if len(selected) < item.Quantity {
				return ErrCardSecretInsufficient
			}
			secrets = append(secrets, selected...)
		}

		ids := make([]uint, 0, len(secrets))
		secretLines := make([]string, 0, len(secrets))
		for _, secret := range secrets {
			ids = append(ids, secret.ID)
			secretLines = append(secretLines, secret.Secret)
		}

		affected, err := secretRepo.MarkUsed(ids, orderID, now)
		if err != nil {
			return err
		}
		if int(affected) != len(ids) {
			return ErrCardSecretInsufficient
		}

		payload := strings.Join(secretLines, "\n")
		fulfillment = &models.Fulfillment{
			OrderID:     orderID,
			Type:        constants.FulfillmentTypeAuto,
			Status:      constants.FulfillmentStatusDelivered,
			Payload:     payload,
			DeliveredAt: &now,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		if err := s.fulfillmentRepo.WithTx(tx).Create(fulfillment); err != nil {
			return ErrFulfillmentCreateFailed
		}
		if err := s.orderRepo.WithTx(tx).UpdateFields(orderID, map[string]interface{}{
			"status":     constants.OrderStatusCompleted,
			"updated_at": now,
		}); err != nil {
			return ErrOrderUpdateFailed
		}
        if order.ParentID!=nil{
            var syncErr error
            parentStatus,syncErr=syncParentStatus(txRepo,*order.ParentID,now)
            if syncErr!=nil{return ErrOrderUpdateFailed}
        }
        if s.downstreamCallbackSvc!=nil{
            if err:=s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,order.ID,now);err!=nil{return err}
            if order.ParentID!=nil{
                if err:=s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,*order.ParentID,now);err!=nil{return err}
            }
        }
		return nil
	})
	if err != nil {
		switch {
		case errors.Is(err, ErrFulfillmentExists):
			return nil, ErrFulfillmentExists
		case errors.Is(err, ErrCardSecretInsufficient):
			return nil, ErrCardSecretInsufficient
		case errors.Is(err, ErrOrderUpdateFailed):
			return nil, ErrOrderUpdateFailed
		case errors.Is(err, ErrFulfillmentNotAuto):
			return nil, ErrFulfillmentNotAuto
        case errors.Is(err,ErrOrderStatusInvalid),errors.Is(err,ErrOrderNotFound),errors.Is(err,ErrOrderFetchFailed),errors.Is(err,ErrFulfillmentInvalid):
            return nil,err
		default:
			return nil, ErrFulfillmentCreateFailed
		}
	}
	if s.queueClient != nil {
		if order.ParentID != nil {
            status:=parentStatus
            if status==""{status=constants.OrderStatusCompleted}
            if _,err:=enqueueOrderStatusEmailTaskIfEligible(s.orderRepo,s.queueClient,s.settingService,s.defaultEmailConfig,*order.ParentID,status);err!=nil{
                logger.Warnw("fulfillment_enqueue_status_email_failed","order_id",order.ID,"target_order_id",*order.ParentID,"status",status,"error",err)
            }
		} else {
			if _, err := enqueueOrderStatusEmailTaskIfEligible(s.orderRepo, s.queueClient, s.settingService, s.defaultEmailConfig, orderID, constants.OrderStatusCompleted); err != nil {
				logger.Warnw("fulfillment_enqueue_status_email_failed",
					"order_id", order.ID,
					"target_order_id", orderID,
					"status", constants.OrderStatusCompleted,
					"error", err,
				)
			}
		}
	}
	// Telegram 通知：交付完成后推送给用户
	notifyOrderID := orderID
	if order.ParentID != nil {
		notifyOrderID = *order.ParentID
	}
	go s.NotifyBotOrderFulfilled(order.UserID, notifyOrderID)
	// B 侧：自动交付完成后触发下游回调
	if s.downstreamCallbackSvc != nil {
		s.downstreamCallbackSvc.EnqueueCallback(orderID)
        if order.ParentID!=nil{s.downstreamCallbackSvc.EnqueueCallback(*order.ParentID)}
	}
	return fulfillment, nil
}

// NotifyBotOrderFulfilled 查找用户 Telegram 绑定并入队 asynq 任务通知 Bot
func (s *FulfillmentService) NotifyBotOrderFulfilled(userID, orderID uint) {
	if s.queueClient == nil || userID == 0 || s.userOAuthIdentityRepo == nil {
		return
	}

	identity, err := s.userOAuthIdentityRepo.GetByUserProvider(userID, "telegram")
	if err != nil {
		logger.Warnw("fulfillment_notify_bot_fetch_identity_failed",
			"order_id", orderID, "user_id", userID, "error", err)
		return
	}
	if identity == nil || strings.TrimSpace(identity.ProviderUserID) == "" {
		return
	}

	if err := s.queueClient.EnqueueBotNotify(queue.BotNotifyPayload{
		EventType:      queue.BotNotifyEventOrderFulfilled,
		OrderID:        orderID,
		TelegramUserID: strings.TrimSpace(identity.ProviderUserID),
	}); err != nil {
		logger.Warnw("fulfillment_notify_bot_enqueue_failed",
			"order_id", orderID, "user_id", userID, "error", err)
	}
}

func normalizeManualDeliveryData(raw models.JSON) models.JSON {
	if len(raw) == 0 {
		return models.JSON{}
	}
	normalized := models.JSON{}
	note := strings.TrimSpace(toStringValue(raw["note"]))
	if note != "" {
		normalized["note"] = note
	}
	if entriesRaw, ok := raw["entries"]; ok {
		entries := normalizeManualDeliveryEntries(entriesRaw)
		if len(entries) > 0 {
			normalized["entries"] = entries
		}
	}

	keys := make([]string, 0, len(raw))
	for key := range raw {
		if key == "note" || key == "entries" {
			continue
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := normalizeManualDeliveryPrimitive(raw[key])
		if value == nil {
			continue
		}
		normalized[key] = value
	}

	return normalized
}

func normalizeManualDeliveryEntries(raw interface{}) []models.JSON {
	appendEntry := func(entries []models.JSON, row map[string]interface{}) []models.JSON {
		key := strings.TrimSpace(toStringValue(row["key"]))
		value := strings.TrimSpace(toStringValue(row["value"]))
		if key == "" && value == "" {
			return entries
		}
		entry := models.JSON{}
		if key != "" {
			entry["key"] = key
		}
		if value != "" {
			entry["value"] = value
		}
		return append(entries, entry)
	}

	entries := make([]models.JSON, 0)
	switch value := raw.(type) {
	case []models.JSON:
		for _, item := range value {
			entries = appendEntry(entries, item)
		}
		return entries
	case []map[string]interface{}:
		for _, item := range value {
			entries = appendEntry(entries, item)
		}
		return entries
	case []interface{}:
		for _, item := range value {
			row, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			entries = appendEntry(entries, row)
		}
		return entries
	default:
		return nil
	}
}

func normalizeManualDeliveryPrimitive(raw interface{}) interface{} {
	switch value := raw.(type) {
	case string:
		text := strings.TrimSpace(value)
		if text == "" {
			return nil
		}
		return text
	case bool:
		return value
	case float64, float32, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
		return value
	default:
		return nil
	}
}

func buildManualDeliveryPayload(data models.JSON) string {
	if len(data) == 0 {
		return ""
	}
	lines := make([]string, 0, 8)
	if note, ok := data["note"].(string); ok && strings.TrimSpace(note) != "" {
		lines = append(lines, note)
	}
	if entries, ok := data["entries"].([]models.JSON); ok {
		for _, item := range entries {
			key := strings.TrimSpace(toStringValue(item["key"]))
			value := strings.TrimSpace(toStringValue(item["value"]))
			if key == "" && value == "" {
				continue
			}
			if key == "" {
				lines = append(lines, value)
				continue
			}
			if value == "" {
				lines = append(lines, key)
				continue
			}
			lines = append(lines, fmt.Sprintf("%s: %s", key, value))
		}
	}

	extraKeys := make([]string, 0, len(data))
	for key := range data {
		if key == "note" || key == "entries" {
			continue
		}
		extraKeys = append(extraKeys, key)
	}
	sort.Strings(extraKeys)
	for _, key := range extraKeys {
		valueText := strings.TrimSpace(toStringValue(data[key]))
		if valueText == "" {
			continue
		}
		lines = append(lines, fmt.Sprintf("%s: %s", key, valueText))
	}

	return strings.TrimSpace(strings.Join(lines, "\n"))
}

func toStringValue(raw interface{}) string {
	switch value := raw.(type) {
	case string:
		return value
	case fmt.Stringer:
		return value.String()
	case float64, float32, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64, bool:
		return fmt.Sprintf("%v", value)
	default:
		return ""
	}
}
