package service

import (
	"bytes"
    "crypto/sha256"
    "encoding/hex"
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

    "github.com/google/uuid"
	"github.com/hibiken/asynq"
    "gorm.io/gorm"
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
    ref,err:=s.refRepo.GetByOrderID(orderID)
    if err!=nil{logger.Warnw("downstream_callback_ref_unavailable","order_id",orderID);return}
    if ref==nil{
        order,err:=s.orderRepo.GetByID(orderID)
        if err!=nil||order==nil||order.ParentID==nil{return}
        ref,err=s.refRepo.GetByOrderID(*order.ParentID)
        if err!=nil||ref==nil{return}
    }
    if strings.TrimSpace(ref.CallbackURL)==""{return}
    order,err:=s.orderRepo.GetByID(ref.OrderID)
    if err!=nil||order==nil{logger.Warnw("downstream_callback_order_unavailable","ref_id",ref.ID);return}
    staged,err:=s.stageCurrentCallback(ref,order,time.Now())
    if err!=nil{logger.Warnw("downstream_callback_stage_failed","ref_id",ref.ID);return}
    if err:=s.enqueueStagedCallback(staged);err!=nil{logger.Warnw("downstream_callback_enqueue_failed","ref_id",ref.ID)}
}

// StageOrderCallbackInTx stores the current root order event in the same
// database transaction as the business transition. No network/queue operation
// occurs before commit. A lost post-commit enqueue is repaired by the existing
// due-event recovery scan, not by blindly resending historical references.
func (s *DownstreamCallbackService) StageOrderCallbackInTx(tx *gorm.DB,orderID uint,at time.Time)error{
    if s==nil||s.refRepo==nil||s.orderRepo==nil{return nil}
    if tx==nil||orderID==0||at.IsZero(){return repository.ErrCallbackOutboxInvalid}
    refs:=repository.NewDownstreamOrderRefRepository(tx)
    orders:=s.orderRepo.WithTx(tx)
    ref,err:=refs.GetByOrderID(orderID)
    if err!=nil{return err}
    // The caller passes the actual root order (or directly referenced leaf).
    // Unrelated ordinary orders need no full order/fulfillment reload.
    if ref==nil||strings.TrimSpace(ref.CallbackURL)==""{return nil}
    order,err:=orders.GetByID(ref.OrderID)
    if err!=nil{return err}
    if order==nil{return ErrOrderNotFound}
    key,err:=callbackEventDigest(ref,order)
    if err!=nil{return err}
    if ref.CallbackRevision>0&&ref.CallbackEventKey==key{return nil}
    staged,err:=refs.StageCallbackEvent(ref.ID,key,at)
    if err!=nil{return err}
    if staged==nil{return repository.ErrCallbackOutboxInvalid}
    return nil
}

func (s *DownstreamCallbackService) enqueueStagedCallback(ref *models.DownstreamOrderRef)error{
    if ref==nil||ref.CallbackRevision==0||ref.CallbackStatus!=constants.CallbackStatusPending||s.queueClient==nil||!s.queueClient.Enabled(){return nil}
    opts:=[]asynq.Option{asynq.Unique(time.Minute)}
    if ref.CallbackNextAt!=nil&&ref.CallbackNextAt.After(time.Now()){opts=append(opts,asynq.ProcessAt(*ref.CallbackNextAt))}
    err:=s.queueClient.EnqueueDownstreamCallback(queue.DownstreamCallbackPayload{DownstreamOrderRefID:ref.ID,Revision:ref.CallbackRevision},opts...)
    if errors.Is(err,asynq.ErrDuplicateTask){return nil}
    return err
}

// RecoverDueCallbacks scans only durably staged events. Pre-migration
// revision-zero rows are excluded, so upgrade never mass-resends history.
func (s *DownstreamCallbackService) RecoverDueCallbacks()error{
    if s.queueClient==nil||!s.queueClient.Enabled(){return nil}
    refs,err:=s.refRepo.ListDueCallbacks(time.Now(),100)
    if err!=nil{return err}
    for i:=range refs{if err:=s.enqueueStagedCallback(&refs[i]);err!=nil{return err}}
    return nil
}

// callbackRequest 回调请求体
type callbackRequest struct {
	Event             string                        `json:"event"`
    EventID           string                        `json:"event_id,omitempty"`
	OrderID           uint                          `json:"order_id"`
	OrderNo           string                        `json:"order_no"`
	DownstreamOrderNo string                        `json:"downstream_order_no"`
	Status            string                        `json:"status"`
	Fulfillment       *upstream.UpstreamFulfillment `json:"fulfillment,omitempty"`
	Timestamp         int64                         `json:"timestamp"`
}

// callbackBody builds a canonical event snapshot; keep timestamp and event ID
// out of the digest.
func callbackBody(ref *models.DownstreamOrderRef,order *models.Order)callbackRequest{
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

    return callbackRequest{Event:event,OrderID:order.ID,OrderNo:order.OrderNo,DownstreamOrderNo:ref.DownstreamOrderNo,Status:order.Status,Fulfillment:fulfillment}
}

func callbackEventDigest(ref *models.DownstreamOrderRef,order *models.Order)(string,error){
    raw,err:=json.Marshal(struct{Destination string;Body callbackRequest}{ref.CallbackURL,callbackBody(ref,order)})
    if err!=nil{return "",err}
    digest:=sha256.Sum256(raw)
    return hex.EncodeToString(digest[:]),nil
}
func (s *DownstreamCallbackService) stageCurrentCallback(ref *models.DownstreamOrderRef,order *models.Order,at time.Time)(*models.DownstreamOrderRef,error){
    key,err:=callbackEventDigest(ref,order)
    if err!=nil{return nil,err}
    if ref.CallbackRevision>0&&ref.CallbackEventKey==key{return ref,nil}
    return s.refRepo.StageCallbackEvent(ref.ID,key,at)
}

// SendCallback claims one current due event. The optional revision is carried
// by new queue tasks; a legacy queued ref ID may stage itself on demand.
func (s *DownstreamCallbackService) SendCallback(refID uint,requested ...uint64)error{
    ref,err:=s.refRepo.GetByID(refID)
    if err!=nil{return err}
    if ref==nil{return ErrDownstreamRefNotFound}
    if strings.TrimSpace(ref.CallbackURL)==""{return nil}
    if len(requested)>0&&requested[0]!=0&&requested[0]!=ref.CallbackRevision{return nil}
    if ref.CallbackStatus!=constants.CallbackStatusPending{return nil}
    order,err:=s.orderRepo.GetByID(ref.OrderID)
    if err!=nil{return err}
    if order==nil{return ErrOrderNotFound}
    at:=time.Now()
    ref,err=s.stageCurrentCallback(ref,order,at)
    if err!=nil{return err}
    if ref==nil||ref.CallbackStatus!=constants.CallbackStatusPending{return nil}
    claim,err:=s.refRepo.ClaimCallback(ref.ID,ref.CallbackRevision,uuid.NewString(),at,at.Add(45*time.Second))
    if err!=nil||claim==nil{return err}
    order,err=s.orderRepo.GetByID(claim.OrderID)
    if err!=nil||order==nil{return s.finishCallbackAttempt(claim,false,false)}
    key,err:=callbackEventDigest(claim,order)
    if err!=nil{return s.finishCallbackAttempt(claim,false,false)}
    if key!=claim.CallbackEventKey{
        if _,err:=s.refRepo.StageCallbackEvent(claim.ID,key,time.Now());err!=nil{return err}
        return s.finishCallbackAttempt(claim,false,false)
    }
    initial,err:=s.credentialRepo.GetByID(claim.ApiCredentialID)
    if err!=nil{return s.finishCallbackAttempt(claim,false,false)}
    if initial==nil||initial.ApiKey==""||initial.ApiSecret==""||order.UserID==0||order.UserID!=initial.UserID{
        if err:=s.finishCallbackAttempt(claim,false,true);err!=nil{return err};return ErrDownstreamCallbackAuthority
    }
    credential,err:=s.credentialRepo.GetByApiKey(initial.ApiKey)
    if err!=nil{return s.finishCallbackAttempt(claim,false,false)}
    if credential==nil||credential.ID!=initial.ID||credential.UserID!=order.UserID||credential.ApiSecret!=initial.ApiSecret||credential.Status!=constants.ApiCredentialStatusApproved||!credential.IsActive||credential.User==nil||credential.User.Status!=constants.UserStatusActive||credential.ApprovedAt==nil||claim.CreatedAt.IsZero()||credential.ApprovedAt.After(claim.CreatedAt){
        if err:=s.finishCallbackAttempt(claim,false,true);err!=nil{return err};return ErrDownstreamCallbackAuthority
    }
    target,err:=upstream.PublicCallbackTarget(claim.CallbackURL)
    if err!=nil{if finishErr:=s.finishCallbackAttempt(claim,false,true);finishErr!=nil{return finishErr};return fmt.Errorf("invalid callback destination")}
    body:=callbackBody(claim,order)
    body.Timestamp=time.Now().Unix()
    // Stable across retries; a sender lease does not guarantee exactly-once
    // remote delivery. Receivers can deduplicate on this signed event ID.
    eventDigest:=sha256.Sum256([]byte(fmt.Sprintf("%d:%d:%s",claim.ID,claim.CallbackRevision,claim.CallbackEventKey)))
    body.EventID=hex.EncodeToString(eventDigest[:])
    raw,err:=json.Marshal(body)
    if err!=nil{return s.finishCallbackAttempt(claim,false,false)}
    req,err:=http.NewRequest("POST",target.String(),bytes.NewReader(raw))
    if err!=nil{return s.finishCallbackAttempt(claim,false,true)}
    req.Header.Set("Content-Type","application/json")
    req.Header.Set("Idempotency-Key",body.EventID)
    req.Header.Set(upstream.HeaderApiKey,credential.ApiKey)
    req.Header.Set(upstream.HeaderTimestamp,fmt.Sprintf("%d",body.Timestamp))
    req.Header.Set(upstream.HeaderSignature,upstream.Sign(credential.ApiSecret,"POST","/api/v1/upstream/callback",body.Timestamp,raw))
    latest,err:=s.refRepo.GetByID(claim.ID)
    if err!=nil{return err}
    if latest==nil||latest.CallbackRevision!=claim.CallbackRevision||latest.CallbackLeaseToken!=claim.CallbackLeaseToken||latest.CallbackEventKey!=claim.CallbackEventKey||latest.CallbackURL!=claim.CallbackURL||latest.ApiCredentialID!=claim.ApiCredentialID||latest.OrderID!=claim.OrderID||latest.CallbackLeaseUntil==nil||!latest.CallbackLeaseUntil.After(time.Now()){
        return s.finishCallbackAttempt(claim,false,false)
    }
    current,err:=s.credentialRepo.IsCurrentActive(credential)
    if err!=nil{return s.finishCallbackAttempt(claim,false,false)}
    if !current{if err:=s.finishCallbackAttempt(claim,false,true);err!=nil{return err};return ErrDownstreamCallbackAuthority}
    client:=*s.httpClient
    client.CheckRedirect=func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}
    resp,err:=client.Do(req)
    if err!=nil{return s.finishCallbackAttempt(claim,false,false)}
    defer resp.Body.Close()
    rawResponse,err:=io.ReadAll(io.LimitReader(resp.Body,4097))
    if err!=nil||len(rawResponse)>4096{return s.finishCallbackAttempt(claim,false,false)}
    var result struct{OK bool `json:"ok"`}
    accepted:=resp.StatusCode==http.StatusOK&&json.Unmarshal(rawResponse,&result)==nil&&result.OK
    return s.finishCallbackAttempt(claim,accepted,false)
}

func (s *DownstreamCallbackService) finishCallbackAttempt(claim *models.DownstreamOrderRef,success,permanent bool)error{
    at:=time.Now()
    var retryAt *time.Time
    if !success&&!permanent&&claim.CallbackRetryCount+1<5{
        delays:=[]time.Duration{30*time.Second,60*time.Second,120*time.Second,300*time.Second}
        idx:=claim.CallbackRetryCount
        if idx<0{idx=0}
        if idx>=len(delays){idx=len(delays)-1}
        next:=at.Add(delays[idx])
        retryAt=&next
    }
    result,err:=s.refRepo.FinishCallback(claim.ID,claim.CallbackRevision,claim.CallbackLeaseToken,at,success,retryAt)
    if err!=nil{return err}
    if !result.Applied&&!result.Newer{return nil}
    latest,err:=s.refRepo.GetByID(claim.ID)
    if err!=nil{return err}
    return s.enqueueStagedCallback(latest)
}
