package service

import (
    "errors"
    "reflect"
    "strings"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/upstream"
    "gorm.io/gorm"
    "gorm.io/gorm/clause"
)

type procurementCallbackChange struct{
    proc *models.ProcurementOrder
    order *models.Order
    delivered,canceled bool
    parentStatus string
}

func (s *ProcurementOrderService) applyProcurementCallback(id uint,raw string,uf *upstream.UpstreamFulfillment,scope *procurementReceiptScope)(*procurementCallbackChange,error){
    status:=strings.ToLower(strings.TrimSpace(raw))
    switch status{
    case "delivered","completed","fulfilled":status="delivered"
    case "canceled","cancelled":status="canceled"
    case "partially_refunded","refunded":
    default:return nil,nil // non-terminal status notifications are acknowledged without mutation
    }
    var change *procurementCallbackChange
    err:=s.procRepo.Transaction(func(tx *gorm.DB)error{
        now:=time.Now()
        var proc models.ProcurementOrder
        if err:=tx.Clauses(clause.Locking{Strength:"UPDATE"}).First(&proc,id).Error;err!=nil{
            if errors.Is(err,gorm.ErrRecordNotFound){return ErrProcurementNotFound};return err
        }
        if scope!=nil{
            if err:=guardProcurementReceiptTx(tx,scope,&proc);err!=nil{return err}
        }
        procRepo:=s.procRepo.WithTx(tx)
        // Refund status is a procurement reconciliation record, not a local
        // wallet refund. Once full, an older partial receipt cannot regress it.
        if status=="refunded"||status=="partially_refunded"{
            if proc.Status==constants.ProcurementStatusRefunded||proc.Status==status{return nil}
            updates:=map[string]interface{}{"updated_at":now}
            if uf!=nil{updates["upstream_payload"]=uf.Payload}
            if err:=procRepo.UpdateStatus(proc.ID,status,updates);err!=nil{return err}
            change=&procurementCallbackChange{proc:&proc}
            return nil
        }
        switch proc.Status{
        case constants.ProcurementStatusRefunded,constants.ProcurementStatusCanceled,constants.ProcurementStatusRejected:
            return nil // stale delivery/cancellation must not reopen a closed procurement
        case constants.ProcurementStatusPartiallyRefunded:
            if status=="canceled"{return nil}
            return ErrProcurementStatusInvalid // ambiguous subsequent delivery requires reconciliation
        case constants.ProcurementStatusFulfilled,constants.ProcurementStatusCompleted:
            if status=="canceled"{return nil}
        case constants.ProcurementStatusAccepted,constants.ProcurementStatusSubmitted:
        default:return ErrProcurementStatusInvalid
        }

        orderRepo:=s.orderRepo.WithTx(tx)
        // Discover the root relationship, then lock root before child. Do not
        // release a payload to a canceled/refunded local order.
        snapshot,err:=orderRepo.GetByID(proc.LocalOrderID)
        if err!=nil{return err};if snapshot==nil{return ErrOrderNotFound}
        var parent *models.Order
        if snapshot.ParentID!=nil{
            parent,err=orderRepo.GetByIDForUpdate(*snapshot.ParentID)
            if err!=nil{return err};if parent==nil||parent.ParentID!=nil{return ErrOrderStatusInvalid}
        }
        order,err:=orderRepo.GetByIDForUpdate(proc.LocalOrderID)
        if err!=nil{return err};if order==nil{return ErrOrderNotFound}
        if order.OrderNo!=proc.LocalOrderNo||(parent==nil)!=(order.ParentID==nil)||
            (parent!=nil&&(*order.ParentID!=parent.ID||parent.UserID!=order.UserID)){return ErrOrderStatusInvalid}
        result:=&procurementCallbackChange{proc:&proc,order:order}
        if status=="canceled"{
            switch order.Status{
            case constants.OrderStatusDelivered,constants.OrderStatusCompleted,constants.OrderStatusPartiallyRefunded,constants.OrderStatusRefunded:
                return ErrProcurementStatusInvalid
            }
            if err:=procRepo.UpdateStatus(proc.ID,constants.ProcurementStatusCanceled,map[string]interface{}{"updated_at":now});err!=nil{return err}
            if order.Status==constants.OrderStatusFulfilling{
                if err:=orderRepo.UpdateStatus(order.ID,constants.OrderStatusPaid,map[string]interface{}{"updated_at":now});err!=nil{return err}
                if parent!=nil{if _,err:=syncParentStatus(orderRepo,parent.ID,now);err!=nil{return err}}
                if err:=s.stageProcurementLocalCallback(tx,order,parent,now);err!=nil{return err}
            }
            result.canceled=true;change=result;return nil
        }

        if parent!=nil&&(parent.Status==constants.OrderStatusCanceled||parent.Status==constants.OrderStatusRefunded||parent.Status==constants.OrderStatusPendingPayment){return ErrOrderStatusInvalid}
        switch order.Status{
        case constants.OrderStatusPaid,constants.OrderStatusFulfilling,constants.OrderStatusDelivered,constants.OrderStatusCompleted:
        default:return ErrOrderStatusInvalid
        }
        fulfillRepo:=s.fulfillmentRepo.WithTx(tx)
        existing,found,err:=fulfillRepo.FindByOrderIDForUpdate(order.ID)
        if err!=nil{return err}
        if found{
            if existing.Type!=constants.FulfillmentTypeUpstream||existing.Status!=constants.FulfillmentStatusDelivered{return ErrFulfillmentExists}
            if uf!=nil&&(uf.Status!=constants.FulfillmentStatusDelivered||existing.Payload!=uf.Payload||
                (len(uf.DeliveryData)>0&&!reflect.DeepEqual(existing.LogisticsJSON,uf.DeliveryData))){return ErrFulfillmentExists}
        }else{
            // A terminal status without fulfillment evidence must be retried,
            // never marked delivered with an empty/missing durable record.
            if uf==nil||uf.Status!=constants.FulfillmentStatusDelivered{return ErrProcurementStatusInvalid}
            deliveredAt:=uf.DeliveredAt;if deliveredAt==nil{deliveredAt=&now}
            existing=&models.Fulfillment{OrderID:order.ID,Type:constants.FulfillmentTypeUpstream,Status:constants.FulfillmentStatusDelivered,Payload:uf.Payload,LogisticsJSON:uf.DeliveryData,DeliveredAt:deliveredAt,CreatedAt:now,UpdatedAt:now}
            if err:=fulfillRepo.Create(existing);err!=nil{return err}
        }
        alreadyLocal:=order.Status==constants.OrderStatusDelivered||order.Status==constants.OrderStatusCompleted
        alreadyProc:=proc.Status==constants.ProcurementStatusFulfilled||proc.Status==constants.ProcurementStatusCompleted
        if alreadyLocal&&alreadyProc&&found{return nil}
        if !alreadyProc{
            if err:=procRepo.UpdateStatus(proc.ID,constants.ProcurementStatusFulfilled,map[string]interface{}{"updated_at":now,"upstream_payload":existing.Payload});err!=nil{return err}
        }
        if !alreadyLocal{
            if err:=orderRepo.UpdateStatus(order.ID,constants.OrderStatusDelivered,map[string]interface{}{"updated_at":now});err!=nil{return err}
        }
        if parent!=nil{
            result.parentStatus,err=syncParentStatus(orderRepo,parent.ID,now);if err!=nil{return err}
        }
        if err:=s.stageProcurementLocalCallback(tx,order,parent,now);err!=nil{return err}
        result.delivered=!alreadyLocal||!found
        change=result
        return nil
    })
    if err!=nil{return nil,err}
    return change,nil
}

// Persist the callback snapshot in the same transaction as the local delivery
// or retryable cancellation state. No transport is used before commit.
func(s *ProcurementOrderService)stageProcurementLocalCallback(tx *gorm.DB,order,parent *models.Order,now time.Time)error{
    if s.downstreamCallbackSvc==nil{return nil}
    if err:=s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,order.ID,now);err!=nil{return err}
    if parent!=nil{return s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,parent.ID,now)}
    return nil
}
