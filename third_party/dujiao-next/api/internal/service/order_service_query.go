package service

import (
    "errors"
	"sort"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/logger"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"

	"github.com/shopspring/decimal"
    "gorm.io/gorm"
)

// BuildLocalRefundRecordsForOrder 构建订单关联的本地退款记录列表。
// 仅返回本地 order_refund_records 数据，不透传更上游退款记录。
func (s *OrderService) BuildLocalRefundRecordsForOrder(order *models.Order) ([]models.JSON, error) {
	recordsJSON := make([]models.JSON, 0)
	if order == nil || s.orderRefundRecordRepo == nil {
		return recordsJSON, nil
	}

	idSet := make(map[uint]struct{}, 4)
	idSet[order.ID] = struct{}{}
	if order.ParentID != nil && *order.ParentID > 0 {
		idSet[*order.ParentID] = struct{}{}
	}
	for i := range order.Children {
		if order.Children[i].ID > 0 {
			idSet[order.Children[i].ID] = struct{}{}
		}
	}

	orderIDs := make([]uint, 0, len(idSet))
	for id := range idSet {
		orderIDs = append(orderIDs, id)
	}

	records, err := s.orderRefundRecordRepo.ListByOrderIDs(orderIDs)
	if err != nil {
		return nil, err
	}
	if len(records) == 0 {
		return recordsJSON, nil
	}

	sort.SliceStable(records, func(i, j int) bool {
		if records[i].CreatedAt.Equal(records[j].CreatedAt) {
			return records[i].ID < records[j].ID
		}
		return records[i].CreatedAt.Before(records[j].CreatedAt)
	})

	recordsJSON = make([]models.JSON, 0, len(records))
	for idx, record := range records {
		recordsJSON = append(recordsJSON, models.JSON{
			// 不暴露内部退款主键，统一返回列表序号。
			"id":          idx + 1,
			"user_id":     record.UserID,
			"guest_email": record.GuestEmail,
			"order_id":    record.OrderID,
			"type":        record.Type,
			"amount":      record.Amount,
			"currency":    record.Currency,
			"remark":      record.Remark,
			"created_at":  record.CreatedAt,
			"updated_at":  record.UpdatedAt,
		})
	}
	return recordsJSON, nil
}

// ensureOrderCanceledIfExpired 读取时懒同步过期订单状态
func (s *OrderService) ensureOrderCanceledIfExpired(order *models.Order) error {
	if order == nil {
		return nil
	}
	if order.Status != constants.OrderStatusPendingPayment {
		return nil
	}
	if order.ExpiresAt == nil {
		return nil
	}
	if order.ExpiresAt.After(time.Now()) {
		return nil
	}
	if err := s.cancelOrderWithChildren(order, true,"order_expired_canceled"); err != nil {
        if errors.Is(err,ErrOrderCancelNotAllowed){
            current,lookupErr:=s.orderRepo.GetByID(order.ID)
            if lookupErr==nil&&current!=nil&&current.Status!=constants.OrderStatusPendingPayment&&current.UserID==order.UserID&&current.OrderNo==order.OrderNo&&(order.UserID!=0||(current.GuestEmail==order.GuestEmail&&current.GuestPassword==order.GuestPassword)){
                *order=*current
                return nil
            }
        }
		return err
	}
	if s.queueClient != nil {
		if _, err := enqueueOrderStatusEmailTaskIfEligible(s.orderRepo, s.queueClient, s.settingService, s.defaultEmailConfig, order.ID, constants.OrderStatusCanceled); err != nil {
			logger.Warnw("order_enqueue_status_email_failed",
				"order_id", order.ID,
				"target_order_id", order.ID,
				"status", constants.OrderStatusCanceled,
				"error", err,
			)
		}
	}
	return nil
}

// ensureOrdersCanceledIfExpired 批量懒同步过期订单状态
func (s *OrderService) ensureOrdersCanceledIfExpired(orders []models.Order) error {
	if len(orders) == 0 {
		return nil
	}
	for i := range orders {
		if err := s.ensureOrderCanceledIfExpired(&orders[i]); err != nil {
			return err
		}
	}
	return nil
}

// expectedRefundStatus 根据订单总额与已退款金额计算应处于的退款状态。
func expectedRefundStatus(order *models.Order) string {
	if order == nil {
		return ""
	}
	if strings.ToLower(strings.TrimSpace(order.Status)) == constants.OrderStatusCanceled {
		return ""
	}
	if order.PaidAt == nil {
		return ""
	}
	total := order.TotalAmount.Decimal.Round(2)
	if total.LessThanOrEqual(decimal.Zero) {
		return ""
	}
	refunded := order.RefundedAmount.Decimal.Round(2)
	if refunded.LessThanOrEqual(decimal.Zero) {
		return ""
	}
	if refunded.GreaterThanOrEqual(total) {
		return constants.OrderStatusRefunded
	}
	return constants.OrderStatusPartiallyRefunded
}

// resolvedParentStatus 计算父订单当前应同步的状态（优先退款状态）。
func resolvedParentStatus(order *models.Order) string {
	if order == nil {
		return ""
	}
	if refundStatus := expectedRefundStatus(order); refundStatus != "" {
		return refundStatus
	}
	return calcParentStatus(order.Children, order.Status)
}

// readRepairTarget preserves durable terminal financial states. A lazy read
// must never downgrade a fully refunded or canceled order based on an
// aggregate/legacy snapshot.
func readRepairTarget(order *models.Order,parent bool)string{
    if order==nil{return ""}
    status:=strings.ToLower(strings.TrimSpace(order.Status))
    if status==constants.OrderStatusCanceled||status==constants.OrderStatusRefunded{return ""}
    target:=expectedRefundStatus(order)
    if parent&&target==""{target=resolvedParentStatus(order)}
    if status==constants.OrderStatusPartiallyRefunded&&target!=constants.OrderStatusRefunded{return ""}
    if target==""||strings.EqualFold(status,target){return ""}
    return target
}
func needsOrderReadRepair(order *models.Order)bool{
    if order==nil{return false}
    if readRepairTarget(order,len(order.Children)>0)!=""{return true}
    for i:=range order.Children{if readRepairTarget(&order.Children[i],false)!=""{return true}}
    return false
}
func sameReadRepairOrder(before,current *models.Order)bool{
    return before!=nil&&current!=nil&&before.ID==current.ID&&before.OrderNo==current.OrderNo&&before.UserID==current.UserID&&
        (before.ParentID==nil)==(current.ParentID==nil)&&(before.ParentID==nil||*before.ParentID==*current.ParentID)&&
        (before.UserID!=0||(before.GuestEmail==current.GuestEmail&&before.GuestPassword==current.GuestPassword))
}
func applyReadRepairStatus(repo repository.OrderRepository,order *models.Order,parent bool,now time.Time)error{
    target:=readRepairTarget(order,parent)
    if target==""{return nil}
    if err:=repo.UpdateStatus(order.ID,target,map[string]interface{}{"updated_at":now});err!=nil{return err}
    order.Status=target;order.UpdatedAt=now
    return nil
}

// ensureOrderRefundStatusSynced only takes a write transaction when the
// observed snapshot suggests a repair. Lock current root then children in ID
// order and recompute from committed state; never write the earlier read.
func(s *OrderService)ensureOrderRefundStatusSynced(order *models.Order)error{
    if !needsOrderReadRepair(order){return nil}
    now:=time.Now()
    var current *models.Order
    err:=s.orderRepo.Transaction(func(tx *gorm.DB)error{
        repo:=s.orderRepo.WithTx(tx)
        rootID:=order.ID
        if order.ParentID!=nil{rootID=*order.ParentID}
        root,err:=repo.GetByIDForUpdateWithChildren(rootID)
        if err!=nil{return err}
        if root==nil||root.ParentID!=nil||root.UserID!=order.UserID{return ErrOrderFetchFailed}
        if root.UserID==0&&(root.GuestEmail!=order.GuestEmail||root.GuestPassword!=order.GuestPassword){return ErrOrderFetchFailed}
        sort.Slice(root.Children,func(i,j int)bool{return root.Children[i].ID<root.Children[j].ID})
        observed:=root
        for i:=range root.Children{
            child,err:=repo.GetByIDForUpdateWithChildren(root.Children[i].ID)
            if err!=nil{return err}
            if child==nil||child.ParentID==nil||*child.ParentID!=root.ID||child.UserID!=root.UserID||len(child.Children)!=0{return ErrOrderFetchFailed}
            if child.UserID==0&&(child.GuestEmail!=root.GuestEmail||child.GuestPassword!=root.GuestPassword){return ErrOrderFetchFailed}
            root.Children[i]=*child
            if child.ID==order.ID{observed=&root.Children[i]}
        }
        if !sameReadRepairOrder(order,observed){return ErrOrderFetchFailed}
        if root.Status!=constants.OrderStatusCanceled{
            for i:=range root.Children{if err:=applyReadRepairStatus(repo,&root.Children[i],false,now);err!=nil{return err}}
            if err:=applyReadRepairStatus(repo,root,len(root.Children)>0,now);err!=nil{return err}
        }
        // Reload the same authorized record before leaving the transaction;
        // the regular load retains the existing items/fulfillment projection.
        current,err=repo.GetByID(order.ID)
        if err!=nil{return err}
        if !sameReadRepairOrder(order,current){return ErrOrderFetchFailed}
        return nil
    })
    if err!=nil{return err}
    *order=*current
    return nil
}

// ensureOrdersRefundStatusSynced 批量懒同步退款相关状态
func (s *OrderService) ensureOrdersRefundStatusSynced(orders []models.Order) error {
	if len(orders) == 0 {
		return nil
	}
	for i := range orders {
		if err := s.ensureOrderRefundStatusSynced(&orders[i]); err != nil {
			return err
		}
	}
	return nil
}

// GetOrderByUser 获取订单详情
func (s *OrderService) GetOrderByUser(orderID uint, userID uint) (*models.Order, error) {
	order, err := s.orderRepo.GetByIDAndUser(orderID, userID)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrOrderNotFound
	}
	if err := s.ensureOrderCanceledIfExpired(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	if err := s.ensureOrderRefundStatusSynced(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	fillOrderItemsFromChildren(order)
	return order, nil
}

// GetOrderByUserOrderNo 按订单号获取用户订单详情
func (s *OrderService) GetOrderByUserOrderNo(orderNo string, userID uint) (*models.Order, error) {
	orderNo = strings.TrimSpace(orderNo)
	if orderNo == "" {
		return nil, ErrOrderNotFound
	}
	order, err := s.orderRepo.GetByOrderNoAndUser(orderNo, userID)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrOrderNotFound
	}
	if err := s.ensureOrderCanceledIfExpired(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	if err := s.ensureOrderRefundStatusSynced(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	fillOrderItemsFromChildren(order)
	return order, nil
}

// GetOrderByGuest 获取游客订单详情
func (s *OrderService) GetOrderByGuest(orderID uint, email, password string) (*models.Order, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	order, err := s.orderRepo.GetByIDAndGuest(orderID, email, password)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrGuestOrderNotFound
	}
	if err := s.ensureOrderCanceledIfExpired(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	if err := s.ensureOrderRefundStatusSynced(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	fillOrderItemsFromChildren(order)
	return order, nil
}

// GetOrderByGuestOrderNo 获取游客订单详情（按订单号）
func (s *OrderService) GetOrderByGuestOrderNo(orderNo, email, password string) (*models.Order, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	order, err := s.orderRepo.GetByOrderNoAndGuest(orderNo, email, password)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrGuestOrderNotFound
	}
	if err := s.ensureOrderCanceledIfExpired(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	if err := s.ensureOrderRefundStatusSynced(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	fillOrderItemsFromChildren(order)
	return order, nil
}

// ListOrdersByUser 获取订单列表
func (s *OrderService) ListOrdersByUser(filter repository.OrderListFilter) ([]models.Order, int64, error) {
	if filter.UserID == 0 {
		return nil, 0, ErrOrderFetchFailed
	}
	orders, total, err := s.orderRepo.ListByUser(filter)
	if err != nil {
		return nil, 0, ErrOrderFetchFailed
	}
	if err := s.ensureOrdersCanceledIfExpired(orders); err != nil {
		return nil, 0, ErrOrderUpdateFailed
	}
	if err := s.ensureOrdersRefundStatusSynced(orders); err != nil {
		return nil, 0, ErrOrderUpdateFailed
	}
	fillOrdersItemsFromChildren(orders)
	return orders, total, nil
}

// StatsOrdersByUser 按状态聚合用户订单数量（基于全量数据，仅复用关键词筛选）
func (s *OrderService) StatsOrdersByUser(filter repository.OrderListFilter) (map[string]int64, error) {
	if filter.UserID == 0 {
		return nil, ErrOrderFetchFailed
	}
	stats, err := s.orderRepo.StatsByUser(filter)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	return stats, nil
}

// ListOrdersByGuest 获取游客订单列表
func (s *OrderService) ListOrdersByGuest(email, password string, page, pageSize int) ([]models.Order, int64, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	orders, total, err := s.orderRepo.ListByGuest(email, password, page, pageSize)
	if err != nil {
		return nil, 0, ErrOrderFetchFailed
	}
	if err := s.ensureOrdersCanceledIfExpired(orders); err != nil {
		return nil, 0, ErrOrderUpdateFailed
	}
	if err := s.ensureOrdersRefundStatusSynced(orders); err != nil {
		return nil, 0, ErrOrderUpdateFailed
	}
	fillOrdersItemsFromChildren(orders)
	return orders, total, nil
}

// ListOrdersForAdmin 管理端订单列表
func (s *OrderService) ListOrdersForAdmin(filter repository.OrderListFilter) ([]models.Order, int64, error) {
	orders, total, err := s.orderRepo.ListAdmin(filter)
	if err != nil {
		return nil, 0, ErrOrderFetchFailed
	}
	if err := s.ensureOrdersCanceledIfExpired(orders); err != nil {
		return nil, 0, ErrOrderUpdateFailed
	}
	if err := s.ensureOrdersRefundStatusSynced(orders); err != nil {
		return nil, 0, ErrOrderUpdateFailed
	}
	fillOrdersItemsFromChildren(orders)
	return orders, total, nil
}

// GetOrderForAdmin 管理端订单详情
func (s *OrderService) GetOrderForAdmin(orderID uint) (*models.Order, error) {
	if orderID == 0 {
		return nil, ErrOrderNotFound
	}
	order, err := s.orderRepo.GetByID(orderID)
	if err != nil {
		return nil, ErrOrderFetchFailed
	}
	if order == nil {
		return nil, ErrOrderNotFound
	}
	if err := s.ensureOrderCanceledIfExpired(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	if err := s.ensureOrderRefundStatusSynced(order); err != nil {
		return nil, ErrOrderUpdateFailed
	}
	fillOrderItemsFromChildren(order)
	return order, nil
}
