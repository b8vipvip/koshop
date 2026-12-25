package service

import (
    "crypto/sha256"
    "encoding/hex"
    "encoding/json"
    "errors"
    "fmt"
    "strings"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/google/uuid"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

var ErrAdminRefundRequestInvalid=errors.New("invalid refund request identity")
var ErrAdminRefundRequestConflict=errors.New("refund request identity already bound to different receipt")

type adminRefundIdentity struct{key,digest string}

// An optional explicit request ID is scoped to the authenticated admin,
// normalized payload and exact operation kind. Legacy callers omit it;
// never guess a key from amount or timing, which would merge valid refunds.
func newAdminRefundIdentity(adminID,orderID uint,requestID,kind,remark string,amount decimal.Decimal)(*adminRefundIdentity,error){
    if strings.TrimSpace(requestID)==""{return nil,nil}
    normalized:=strings.ToLower(strings.TrimSpace(requestID))
    id,err:=uuid.Parse(normalized)
    if adminID==0||err!=nil||id==uuid.Nil||id.String()!=normalized{return nil,ErrAdminRefundRequestInvalid}
    key:=sha256.Sum256([]byte(fmt.Sprintf("admin-refund:%d:%s",adminID,id.String())))
    raw,err:=json.Marshal(struct{AdminID,OrderID uint;Kind,Remark,Amount string}{adminID,orderID,kind,strings.TrimSpace(remark),amount.Round(2).StringFixed(2)})
    if err!=nil{return nil,err}
    digest:=sha256.Sum256(raw)
    return &adminRefundIdentity{hex.EncodeToString(key[:]),hex.EncodeToString(digest[:])},nil
}
func lookupAdminRefundReplay(tx *gorm.DB,meta *adminRefundIdentity,orderID uint,kind string)(*models.OrderRefundRecord,error){
    if meta==nil{return nil,nil}
    var record models.OrderRefundRecord
    err:=tx.Unscoped().Where("request_key = ?",meta.key).Take(&record).Error
    if errors.Is(err,gorm.ErrRecordNotFound){return nil,nil}
    if err!=nil{return nil,err}
    if record.DeletedAt.Valid||record.RequestDigest!=meta.digest||record.OrderID!=orderID||record.Type!=kind{return nil,ErrAdminRefundRequestConflict}
    record.RequestReplay=true
    return &record,nil
}
func bindAdminRefundRecord(record *models.OrderRefundRecord,meta *adminRefundIdentity,txnID *uint){
    if meta==nil{return}
    record.RequestKey=&meta.key
    record.RequestDigest=meta.digest
    record.WalletTransactionID=txnID
}
func refundRecordStorageError(err error,meta *adminRefundIdentity)error{
    if meta!=nil&&isUniqueViolation(err){return ErrAdminRefundRequestConflict}
    return ErrRefundRecordCreateFailed
}
func replayRefundWalletTransaction(tx *gorm.DB,record *models.OrderRefundRecord)(*models.WalletTransaction,error){
    if record==nil||record.WalletTransactionID==nil||*record.WalletTransactionID==0{return nil,ErrAdminRefundRequestConflict}
    var txn models.WalletTransaction
    if err:=tx.First(&txn,*record.WalletTransactionID).Error;err!=nil{return nil,err}
    if txn.OrderID==nil||*txn.OrderID!=record.OrderID||txn.UserID!=record.UserID||txn.Type!=constants.WalletTxnTypeAdminRefund||
        txn.Direction!=constants.WalletTxnDirectionIn||!txn.Amount.Decimal.Equal(record.Amount.Decimal){return nil,ErrAdminRefundRequestConflict}
    return &txn,nil
}
