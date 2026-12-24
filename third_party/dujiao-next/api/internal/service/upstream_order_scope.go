package service

import(
    "errors"
    "strings"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "gorm.io/gorm"
)

var ErrDownstreamOrderAlreadyExists=errors.New("downstream order already exists")
var ErrDownstreamOrderAuthority=errors.New("downstream order credential or request scope invalid")

// Scope is trusted only after the signature middleware and the transaction's
// independent durable credential check. Never serialize credential secrets.
type DownstreamOrderScope struct{
    Credential *models.ApiCredential
    OrderNo,TraceID,CallbackURL string
}
func validDownstreamOrderScope(scope *DownstreamOrderScope,userID uint)bool{
    return scope!=nil&&scope.Credential!=nil&&scope.Credential.ID!=0&&userID!=0&&scope.Credential.UserID==userID&&scope.OrderNo==strings.TrimSpace(scope.OrderNo)&&scope.OrderNo!=""&&len(scope.OrderNo)<=64&&len(scope.TraceID)<=64&&len(scope.CallbackURL)<=500
}

// The caller uses SERIALIZABLE isolation, and the active credential row is
// conditionally written before checking the downstream-order predicate. A
// competing same-credential transaction must serialize or fail; no ambiguity
// is accepted. Order, reserved stock and reference share one transaction.
func guardDownstreamOrderTx(tx *gorm.DB,scope *DownstreamOrderScope,userID uint)error{
    if !validDownstreamOrderScope(scope,userID){return ErrDownstreamOrderAuthority}
    current,err:=repository.NewApiCredentialRepository(tx).RecordUseIfCurrent(scope.Credential,time.Now())
    if err!=nil{return err}
    if !current{return ErrDownstreamOrderAuthority}
    existing,err:=repository.NewDownstreamOrderRefRepository(tx).GetByCredentialAndDownstreamNo(scope.Credential.ID,scope.OrderNo)
    if err!=nil{return err}
    if existing!=nil{return ErrDownstreamOrderAlreadyExists}
    return nil
}
func createDownstreamOrderRefTx(tx *gorm.DB,scope *DownstreamOrderScope,orderID uint)error{
    if orderID==0{return ErrDownstreamOrderAuthority}
    return repository.NewDownstreamOrderRefRepository(tx).Create(&models.DownstreamOrderRef{
        OrderID:orderID,ApiCredentialID:scope.Credential.ID,DownstreamOrderNo:scope.OrderNo,
        CallbackURL:scope.CallbackURL,TraceID:scope.TraceID,CallbackStatus:constants.CallbackStatusPending,
    })
}
