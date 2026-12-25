package service

import (
    "time"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/logger"
    "gorm.io/gorm"
)

// Refund status and callback revision share one commit. The locked family
// captures the exact pre-transition status; only touched members whose
// status changed need a new downstream status event. Replay exits before
// this code, so the same request cannot create a second callback revision.
func stageAdminRefundCallbacks(svc *DownstreamCallbackService,tx *gorm.DB,repo *repository.GormOrderRepository,family *lockedRefundFamily,now time.Time)([]uint,error){
    if svc==nil{return nil,nil}
    if family==nil||family.root==nil||repo==nil{return nil,ErrOrderUpdateFailed}
    before:=map[uint]string{family.root.ID:family.root.Status}
    for _,child:=range family.root.Children{before[child.ID]=child.Status}
    current,err:=repo.GetByID(family.root.ID);if err!=nil{return nil,err}
    if current==nil{return nil,ErrOrderNotFound}
    var staged []uint
    if status,ok:=before[current.ID];ok&&status!=current.Status{
        if err:=svc.StageOrderCallbackInTx(tx,current.ID,now);err!=nil{return nil,err};staged=append(staged,current.ID)
    }
    for _,child:=range current.Children{
        if status,ok:=before[child.ID];ok&&status!=child.Status{
            if err:=svc.StageOrderCallbackInTx(tx,child.ID,now);err!=nil{return nil,err};staged=append(staged,child.ID)
        }
    }
    return staged,nil
}

// Post-commit, enqueue only revisions already staged on exact references.
// A queue outage leaves the durable event due for periodic recovery.
func enqueueAdminRefundCallbacks(svc *DownstreamCallbackService,ids []uint){
    if svc==nil||svc.refRepo==nil{return}
    for _,id:=range ids{
        ref,err:=svc.refRepo.GetByOrderID(id)
        if err!=nil{logger.Warnw("refund_callback_ref_unavailable","order_id",id);continue}
        if err:=svc.enqueueStagedCallback(ref);err!=nil{logger.Warnw("refund_callback_enqueue_failed","order_id",id)}
    }
}
