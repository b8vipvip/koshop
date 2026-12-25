package repository

import (
    "encoding/hex"
    "errors"
    "strings"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "gorm.io/gorm"
    "gorm.io/gorm/clause"
)

var ErrCallbackOutboxInvalid=errors.New("invalid callback outbox operation")

type CallbackFinishResult struct{ Applied,Newer bool }

// StageCallbackEvent creates one generation for a distinct payload digest.
// An active older lease is deliberately kept until it finishes or expires.
func (r *GormDownstreamOrderRefRepository) StageCallbackEvent(id uint,key string,at time.Time)(*models.DownstreamOrderRef,error){
    _,keyErr:=hex.DecodeString(key)
    if id==0||len(key)!=64||keyErr!=nil||at.IsZero(){return nil,ErrCallbackOutboxInvalid}
    var snapshot *models.DownstreamOrderRef
    err:=r.db.Transaction(func(tx *gorm.DB)error{
        result:=tx.Model(&models.DownstreamOrderRef{}).Where("id = ? AND TRIM(callback_url) <> '' AND (callback_revision = 0 OR callback_event_key <> ?)",id,key).
            Updates(map[string]interface{}{"callback_revision":gorm.Expr("callback_revision + 1"),"callback_event_key":key,"callback_status":constants.CallbackStatusPending,"callback_retry_count":0,"callback_next_at":at})
        if result.Error!=nil{return result.Error}
        row,err:=NewDownstreamOrderRefRepository(tx).GetByID(id)
        if err!=nil{return err}
        if row!=nil&&row.CallbackRevision>0&&row.CallbackEventKey==key&&strings.TrimSpace(row.CallbackURL)!=""{snapshot=row}
        return nil
    })
    return snapshot,err
}

// ClaimCallback atomically claims one due generation. The worker must use
// its exact claim token for completion; stale workers cannot overwrite it.
func (r *GormDownstreamOrderRefRepository) ClaimCallback(id uint,revision uint64,token string,at,until time.Time)(*models.DownstreamOrderRef,error){
    if id==0||revision==0||token==""||len(token)>64||at.IsZero()||!until.After(at){return nil,ErrCallbackOutboxInvalid}
    var claimed *models.DownstreamOrderRef
    err:=r.db.Transaction(func(tx *gorm.DB)error{
        result:=tx.Model(&models.DownstreamOrderRef{}).Where("id = ? AND callback_revision = ? AND callback_status = ? AND TRIM(callback_url) <> ''",id,revision,constants.CallbackStatusPending).
            Where("(callback_next_at IS NULL OR callback_next_at <= ?) AND (callback_lease_until IS NULL OR callback_lease_until <= ?)",at,at).
            Updates(map[string]interface{}{"callback_lease_token":token,"callback_lease_revision":revision,"callback_lease_until":until})
        if result.Error!=nil{return result.Error}
        if result.RowsAffected!=1{return nil}
        var err error
        claimed,err=NewDownstreamOrderRefRepository(tx).GetByID(id)
        return err
    })
    return claimed,err
}

// FinishCallback only affects the exact claimed lease. If a newer event
// arrived, release that old lease but leave the new pending generation alone.
func (r *GormDownstreamOrderRefRepository) FinishCallback(id uint,revision uint64,token string,at time.Time,success bool,retryAt *time.Time)(CallbackFinishResult,error){
    if id==0||revision==0||token==""||at.IsZero()||(!success&&retryAt!=nil&&!retryAt.After(at)){return CallbackFinishResult{},ErrCallbackOutboxInvalid}
    var finished CallbackFinishResult
    err:=r.db.Transaction(func(tx *gorm.DB)error{
        var row models.DownstreamOrderRef
        err:=tx.Clauses(clause.Locking{Strength:"UPDATE"}).Where("id = ? AND callback_lease_token = ? AND callback_lease_revision = ?",id,token,revision).Take(&row).Error
        if errors.Is(err,gorm.ErrRecordNotFound){return nil}
        if err!=nil{return err}
        q:=tx.Model(&models.DownstreamOrderRef{}).Where("id = ? AND callback_lease_token = ? AND callback_lease_revision = ? AND callback_revision = ?",id,token,revision,row.CallbackRevision)
        fields:=map[string]interface{}{"callback_lease_token":"","callback_lease_revision":0,"callback_lease_until":nil}
        if row.CallbackRevision!=revision{
            result:=q.Updates(fields)
            finished.Newer=result.RowsAffected==1
            return result.Error
        }
        fields["last_callback_at"]=gorm.Expr("CASE WHEN last_callback_at IS NULL OR last_callback_at < ? THEN ? ELSE last_callback_at END",at,at)
        if success{
            fields["callback_status"]=constants.CallbackStatusSent
            fields["callback_next_at"]=nil
        }else{
            retries:=row.CallbackRetryCount+1
            fields["callback_retry_count"]=retries
            if retries>=5||retryAt==nil{fields["callback_status"]=constants.CallbackStatusFailed;fields["callback_next_at"]=nil}else{fields["callback_status"]=constants.CallbackStatusPending;fields["callback_next_at"]=*retryAt}
        }
        result:=q.Updates(fields)
        finished.Applied=result.RowsAffected==1
        return result.Error
    })
    if err!=nil{return CallbackFinishResult{},err}
    return finished,nil
}

// Only previously staged events are recoverable. Historical pending rows
// with revision zero are not blindly sent by a new scheduler on upgrade.
func (r *GormDownstreamOrderRefRepository) ListDueCallbacks(at time.Time,limit int)([]models.DownstreamOrderRef,error){
    if at.IsZero()||limit<=0||limit>100{return nil,ErrCallbackOutboxInvalid}
    var refs []models.DownstreamOrderRef
    err:=r.db.Where("callback_revision > 0 AND callback_status = ? AND TRIM(callback_url) <> ''",constants.CallbackStatusPending).
        Where("(callback_next_at IS NULL OR callback_next_at <= ?) AND (callback_lease_until IS NULL OR callback_lease_until <= ?)",at,at).
        Order("callback_next_at ASC,id ASC").Limit(limit).Find(&refs).Error
    return refs,err
}
