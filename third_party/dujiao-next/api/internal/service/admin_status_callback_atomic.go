package service

import (
    "time"
    "github.com/dujiao-next/internal/logger"
    "github.com/dujiao-next/internal/models"
    "gorm.io/gorm"
)

// The order transition, parent aggregate and exact downstream status events
// must share one transaction. Root/child locks were acquired by the caller;
// never run the parent write after commit (a concurrent refund/cancel could
// otherwise supersede the previously checked state).
func(s *OrderService)stageAdminStatusTransition(tx *gorm.DB,before *models.Order,now time.Time)([]uint,error){
    if before==nil{return nil,ErrOrderNotFound}
    repo:=s.orderRepo.WithTx(tx)
    var changed []uint
    if before.ParentID!=nil{
        parent,err:=repo.GetByID(*before.ParentID)
        if err!=nil{return nil,err}
        if parent==nil{return nil,ErrOrderNotFound}
        status,err:=syncParentStatus(repo,parent.ID,now)
        if err!=nil{return nil,err}
        if status!=parent.Status{changed=append(changed,parent.ID)}
    }
    if s.downstreamCallbackSvc==nil{return nil,nil}
    current,err:=repo.GetByID(before.ID)
    if err!=nil{return nil,err}
    if current==nil{return nil,ErrOrderNotFound}
    if before.Status!=current.Status{changed=append(changed,current.ID)}
    previous:=map[uint]string{}
    for _,child:=range before.Children{previous[child.ID]=child.Status}
    for _,child:=range current.Children{
        if status,ok:=previous[child.ID];ok&&status!=child.Status{changed=append(changed,child.ID)}
    }
    for _,id:=range changed{if err:=s.downstreamCallbackSvc.StageOrderCallbackInTx(tx,id,now);err!=nil{return nil,err}}
    return changed,nil
}

// Queue only exact committed references. The durable scanner will repair
// a lost post-commit enqueue without generating another event revision.
func(s *OrderService)enqueueAdminStatusCallbacks(ids []uint){
    svc:=s.downstreamCallbackSvc
    if svc==nil||svc.refRepo==nil{return}
    for _,id:=range ids{
        ref,err:=svc.refRepo.GetByOrderID(id)
        if err!=nil{logger.Warnw("admin_status_callback_ref_unavailable","order_id",id);continue}
        if err:=svc.enqueueStagedCallback(ref);err!=nil{logger.Warnw("admin_status_callback_enqueue_failed","order_id",id)}
    }
}
