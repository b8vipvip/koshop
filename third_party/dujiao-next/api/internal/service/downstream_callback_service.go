package service

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/logger"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/queue"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/upstream"

	"github.com/hibiken/asynq"
)

var (
	ErrDownstreamRefNotFound = errors.New("downstream order ref not found")
	ErrDownstreamCallbackAuthority = errors.New("downstream callback credential or order authority unavailable")
)

// DownstreamCallbackService B 侧下游回调通知服务
type DownstreamCallbackService struct {
	refRepo        repository.DownstreamOrderRefRepository
	orderRepo      repository.OrderRepository
	credentialRepo repository.ApiCredentialRepository
	queueClient    *queue.Client
	httpClient     *http.Client
}

// NewDownstreamCallbackService 创建下游回调服务
func NewDownstreamCallbackService(
	refRepo repository.DownstreamOrderRefRepository,
	orderRepo repository.OrderRepository,
	credentialRepo repository.ApiCredentialRepository,
	queueClient *queue.Client,
) *DownstreamCallbackService {
	return &DownstreamCallbackService{
		refRepo:        refRepo,
		orderRepo:      orderRepo,
		credentialRepo: credentialRepo,
		queueClient:    queueClient,
		httpClient: upstream.NewPublicCallbackHTTPClient(),
	}
}

// CreateRef 创建下游订单引用
func (s *DownstreamCallbackService) CreateRef(ref *models.DownstreamOrderRef) error {
	if ref == nil || ref.OrderID == 0 {
		return errors.New("invalid downstream order ref")
	}
	ref.CallbackStatus = constants.CallbackStatusPending
	return s.refRepo.Create(ref)
}

// GetByOrderID 根据订单 ID 查询下游引用
func (s *DownstreamCallbackService) GetByOrderID(orderID uint) (*models.DownstreamOrderRef, error) {
	return s.refRepo.GetByOrderID(orderID)
}

// EnqueueCallback 当 B 侧订单状态变更时，检查是否需要回调下游
func (s *DownstreamCallbackService) EnqueueCallback(orderID uint) {
	if s.queueClient == nil {
		logger.Debugw("downstream_callback_skip_no_queue", "order_id", orderID)
		return
	}
	ref, err := s.refRepo.GetByOrderID(orderID)
	if err != nil || ref == nil {
		// 子订单没有 ref，尝试通过父订单查找
		order, orderErr := s.orderRepo.GetByID(orderID)
		if orderErr != nil || order == nil || order.ParentID == nil {
			logger.Debugw("downstream_callback_skip_no_ref", "order_id", orderID, "error", err)
			return
		}
		ref, err = s.refRepo.GetByOrderID(*order.ParentID)
		if err != nil || ref == nil {
			logger.Debugw("downstream_callback_skip_no_ref", "order_id", orderID, "parent_id", *order.ParentID, "error", err)
			return
		}
		logger.Debugw("downstream_callback_resolved_parent_ref", "order_id", orderID, "parent_id", *order.ParentID, "ref_id", ref.ID)
	}
	if strings.TrimSpace(ref.CallbackURL) == "" {
		logger.Warnw("downstream_callback_skip_empty_url", "order_id", orderID, "ref_id", ref.ID)
		return
	}
	logger.Infow("downstream_callback_enqueue",
		"order_id", orderID,
		"ref_id", ref.ID,
		"callback_status", ref.CallbackStatus,
	)
	if ref.CallbackStatus != constants.CallbackStatusPending {
		// 重新发送：重置状态和重试计数
		ref.CallbackStatus = constants.CallbackStatusPending
		ref.CallbackRetryCount = 0
		_ = s.refRepo.Update(ref)
	}
	if err := s.queueClient.EnqueueDownstreamCallback(queue.DownstreamCallbackPayload{
		DownstreamOrderRefID: ref.ID,
	}); err != nil {
		logger.Warnw("downstream_enqueue_callback_failed",
			"order_id", orderID,
			"ref_id", ref.ID,
			"error", err,
		)
	}
}

// callbackRequest 回调请求体
type callbackRequest struct {
	Event             string                        `json:"event"`
	OrderID           uint                          `json:"order_id"`
	OrderNo           string                        `json:"order_no"`
	DownstreamOrderNo string                        `json:"downstream_order_no"`
	Status            string                        `json:"status"`
	Fulfillment       *upstream.UpstreamFulfillment `json:"fulfillment,omitempty"`
	Timestamp         int64                         `json:"timestamp"`
}

// SendCallback 执行回调发送
func (s *DownstreamCallbackService) SendCallback(refID uint) error {
	ref, err := s.refRepo.GetByID(refID)
	if err != nil {
		return err
	}
	if ref == nil {
		return ErrDownstreamRefNotFound
	}
	if strings.TrimSpace(ref.CallbackURL) == "" {
		return nil
	}

	// 查询订单
	order, err := s.orderRepo.GetByID(ref.OrderID)
	if err != nil || order == nil {
		logger.Warnw("downstream_callback_order_not_found", "ref_id", ref.ID, "order_id", ref.OrderID)
        if err!=nil{return err}
		return ErrOrderNotFound
	}

    // The original order reference and credential must have the same owner,
    // and the currently approved key must still belong to an active account.
    initial,err:=s.credentialRepo.GetByID(ref.ApiCredentialID)
    if err!=nil{return ErrDownstreamCallbackAuthority}
    if initial==nil||initial.ApiKey==""||initial.ApiSecret==""||order.UserID==0||order.UserID!=initial.UserID{return ErrDownstreamCallbackAuthority}
    credential,err:=s.credentialRepo.GetByApiKey(initial.ApiKey)
    if err!=nil||credential==nil||credential.ID!=initial.ID||credential.UserID!=order.UserID||credential.ApiSecret!=initial.ApiSecret||credential.Status!=constants.ApiCredentialStatusApproved||!credential.IsActive||credential.User==nil||credential.User.Status!=constants.UserStatusActive{return ErrDownstreamCallbackAuthority}
    // Explicitly reapproved credentials must not notify older order
    // references. A durable generation linkage for legacy refs is a
    // separate migration; timestamps alone are not proof of generation.
    if credential.ApprovedAt==nil||ref.CreatedAt.IsZero()||credential.ApprovedAt.After(ref.CreatedAt){return ErrDownstreamCallbackAuthority}
    target,err:=upstream.PublicCallbackTarget(ref.CallbackURL)
    if err!=nil{return fmt.Errorf("invalid callback destination")}

	// 构建回调请求
	event := "order.status_changed"
	if order.Status == constants.OrderStatusDelivered || order.Status == constants.OrderStatusCompleted {
		event = "order.fulfilled"
	}

	// 获取交付信息：优先使用订单自身的 fulfillment，否则从子订单中获取
	sourceFulfillment := order.Fulfillment
	if sourceFulfillment == nil && len(order.Children) > 0 {
		for i := range order.Children {
			if order.Children[i].Fulfillment != nil {
				sourceFulfillment = order.Children[i].Fulfillment
				break
			}
		}
	}

	var fulfillment *upstream.UpstreamFulfillment
	if sourceFulfillment != nil && sourceFulfillment.Status == constants.FulfillmentStatusDelivered {
		fulfillment = &upstream.UpstreamFulfillment{
			Type:         sourceFulfillment.Type,
			Status:       sourceFulfillment.Status,
			Payload:      sourceFulfillment.Payload,
			DeliveryData: sourceFulfillment.LogisticsJSON,
		}
		if sourceFulfillment.DeliveredAt != nil {
			fulfillment.DeliveredAt = sourceFulfillment.DeliveredAt
		}
	}

	now := time.Now()
	timestamp := now.Unix()
	reqBody := callbackRequest{
		Event:             event,
		OrderID:           order.ID,
		OrderNo:           order.OrderNo,
		DownstreamOrderNo: ref.DownstreamOrderNo,
		Status:            order.Status,
		Fulfillment:       fulfillment,
		Timestamp:         timestamp,
	}

	bodyBytes, err := json.Marshal(reqBody)
	if err != nil {
		return err
	}

	// 签名
	signature := upstream.Sign(credential.ApiSecret, "POST", "/api/v1/upstream/callback", timestamp, bodyBytes)

	// 发送请求
	logger.Infow("downstream_callback_sending",
		"ref_id", ref.ID,
		"order_id", order.ID,
		"event", event,
		"status", order.Status,
		"has_fulfillment", fulfillment != nil,
	)

	httpReq, err := http.NewRequest("POST", target.String(), bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set(upstream.HeaderApiKey, credential.ApiKey)
	httpReq.Header.Set(upstream.HeaderTimestamp, fmt.Sprintf("%d", timestamp))
	httpReq.Header.Set(upstream.HeaderSignature, signature)

    current,err:=s.credentialRepo.IsCurrentActive(credential)
    if err!=nil||!current{return ErrDownstreamCallbackAuthority}
    client:=*s.httpClient
    client.CheckRedirect=func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}
	resp, err := client.Do(httpReq)
	if err != nil {
		logger.Warnw("downstream_callback_http_error","ref_id",ref.ID)
		return s.handleCallbackFailure(ref,&now,fmt.Errorf("callback transport failed"))
	}
	defer resp.Body.Close()

    respBody,readErr:=io.ReadAll(io.LimitReader(resp.Body,4097))
    if readErr!=nil||len(respBody)>4096{
        return s.handleCallbackFailure(ref,&now,fmt.Errorf("callback response invalid"))
    }

	if resp.StatusCode == http.StatusOK {
		var result struct {
			OK bool `json:"ok"`
		}
		if json.Unmarshal(respBody, &result) == nil && result.OK {
			ref.CallbackStatus = constants.CallbackStatusSent
			ref.LastCallbackAt = &now
			return s.refRepo.Update(ref)
		}
	}

	return s.handleCallbackFailure(ref, &now, fmt.Errorf("callback returned status %d", resp.StatusCode))
}

func (s *DownstreamCallbackService) handleCallbackFailure(ref *models.DownstreamOrderRef, now *time.Time, callbackErr error) error {
	ref.CallbackRetryCount++
	ref.LastCallbackAt = now

	maxRetries := 5
	if ref.CallbackRetryCount >= maxRetries {
		ref.CallbackStatus = constants.CallbackStatusFailed
		logger.Warnw("downstream_callback_max_retries",
			"ref_id", ref.ID,
			"order_id", ref.OrderID,
			"retry_count", ref.CallbackRetryCount,
			"error", callbackErr,
		)
	} else {
		// 递增间隔重试：30s, 60s, 120s, 300s
		delays := []time.Duration{30 * time.Second, 60 * time.Second, 120 * time.Second, 300 * time.Second}
		idx := ref.CallbackRetryCount - 1
		if idx >= len(delays) {
			idx = len(delays) - 1
		}
		delay := delays[idx]

		if s.queueClient != nil {
			if err := s.queueClient.EnqueueDownstreamCallback(queue.DownstreamCallbackPayload{
				DownstreamOrderRefID: ref.ID,
			}, asynq.ProcessIn(delay)); err != nil {
				logger.Warnw("downstream_callback_requeue_failed",
					"ref_id", ref.ID,
					"error", err,
				)
			}
		}
	}

	return s.refRepo.Update(ref)
}
