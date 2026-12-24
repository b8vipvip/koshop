package service

import (
    "errors"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "gorm.io/gorm"
    "gorm.io/gorm/clause"
)

// guardDownstreamPaymentTx runs after the order is locked and before a wallet
// debit. Lock the authenticated account generation, then write only current
// credential telemetry, then check the exact durable reference. The account
// and credential locks survive for the whole payment transaction.
func guardDownstreamPaymentTx(tx *gorm.DB,scope *DownstreamOrderScope,order *models.Order) error {
    if tx==nil || order==nil || order.ID==0 || order.ParentID!=nil || !validDownstreamOrderScope(scope,order.UserID) || scope.Credential.User==nil || scope.Credential.User.ID!=order.UserID {
        return ErrDownstreamOrderAuthority
    }
    var owner models.User
    err:=tx.Clauses(clause.Locking{Strength:"UPDATE"}).Where("id = ? AND token_version = ? AND status = ?",order.UserID,scope.Credential.User.TokenVersion,constants.UserStatusActive).Take(&owner).Error
    if errors.Is(err,gorm.ErrRecordNotFound){return ErrDownstreamOrderAuthority}
    if err!=nil{return err}
    current,err:=repository.NewApiCredentialRepository(tx).RecordUseIfCurrent(scope.Credential,time.Now())
    if err!=nil{return err}
    if !current{return ErrDownstreamOrderAuthority}
    ref,err:=repository.NewDownstreamOrderRefRepository(tx).GetByCredentialAndDownstreamNo(scope.Credential.ID,scope.OrderNo)
    if err!=nil{return err}
    if ref==nil||ref.OrderID!=order.ID||ref.ApiCredentialID!=scope.Credential.ID||ref.CallbackURL!=scope.CallbackURL||ref.TraceID!=scope.TraceID{return ErrDownstreamOrderAuthority}
    return nil
}
