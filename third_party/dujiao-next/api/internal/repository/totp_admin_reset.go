package repository

import (
    "errors"
    "time"

    "github.com/dujiao-next/internal/models"
    "gorm.io/gorm"
    "gorm.io/gorm/clause"
)

// Serialized with credential revocation, admin deletion and super-admin
// changes. The user reset route still requires its ordinary RBAC permission;
// this additional database check binds the actor's authenticated generation.
func lockResetOperator(tx *gorm.DB,id uint,version uint64,requireSuper bool)(bool,error){
    if id==0{return false,nil}
    var actor models.Admin
    q:=tx.Model(&models.Admin{}).Select("id").Clauses(clause.Locking{Strength:"UPDATE"}).Where("id = ? AND token_version = ?",id,version)
    if requireSuper{q=q.Where("is_super = ?",true)}
    err:=q.Take(&actor).Error
    if errors.Is(err,gorm.ErrRecordNotFound){return false,nil}
    return err==nil,err
}

func exactResetEnrollment(q *gorm.DB, enabled *time.Time,secret,pending string,expiry *time.Time)*gorm.DB{
    q=q.Where("COALESCE(totp_secret,'') = ? AND COALESCE(totp_pending_secret,'') = ?",secret,pending)
    if enabled==nil{q=q.Where("totp_enabled_at IS NULL")}else{q=q.Where("totp_enabled_at = ?",*enabled)}
    if expiry==nil{q=q.Where("totp_pending_expires_at IS NULL")}else{q=q.Where("totp_pending_expires_at = ?",*expiry)}
    return q
}

func resetEnrollmentFields()map[string]interface{}{
    now:=time.Now()
    return map[string]interface{}{
        "totp_secret":"","totp_enabled_at":nil,"totp_pending_secret":"","totp_pending_expires_at":nil,"recovery_codes":"",
        "token_version":gorm.Expr("token_version + 1"),
        "token_invalid_before":gorm.Expr("CASE WHEN token_invalid_before IS NULL OR token_invalid_before < ? THEN ? ELSE token_invalid_before END",now,now),
    }
}

// Never clear a target's replacement enrollment with an obsolete admin
// reset. Super-admin authority is checked in the same transaction.
func (r *GormAdminRepository) ResetTOTPByAdminIfCurrent(operatorID uint,operatorVersion uint64,before *models.Admin)(bool,error){
    if before==nil||before.ID==0||operatorID==0||operatorID==before.ID{return false,nil}
    changed:=false
    err:=r.db.Transaction(func(tx *gorm.DB)error{
        current,err:=lockResetOperator(tx,operatorID,operatorVersion,true)
        if err!=nil||!current{return err}
        q:=tx.Model(&models.Admin{}).Where("id = ? AND token_version = ? AND username = ? AND is_super = ?",before.ID,before.TokenVersion,before.Username,before.IsSuper)
        result:=exactResetEnrollment(q,before.TOTPEnabledAt,before.TOTPSecret,before.TOTPPendingSecret,before.TOTPPendingExpiresAt).Updates(resetEnrollmentFields())
        changed=result.RowsAffected==1
        return result.Error
    })
    return changed&&err==nil,err
}

func (r *GormUserRepository) ResetTOTPByAdminIfCurrent(operatorID uint,operatorVersion uint64,before *models.User)(bool,error){
    if before==nil||before.ID==0||operatorID==0||before.TOTPEnabledAt==nil{return false,nil}
    changed:=false
    err:=r.db.Transaction(func(tx *gorm.DB)error{
        current,err:=lockResetOperator(tx,operatorID,operatorVersion,false)
        if err!=nil||!current{return err}
        q:=tx.Model(&models.User{}).Where("id = ? AND token_version = ? AND email = ? AND status = ?",before.ID,before.TokenVersion,before.Email,before.Status)
        result:=exactResetEnrollment(q,before.TOTPEnabledAt,before.TOTPSecret,before.TOTPPendingSecret,before.TOTPPendingExpiresAt).Updates(resetEnrollmentFields())
        changed=result.RowsAffected==1
        return result.Error
    })
    return changed&&err==nil,err
}
