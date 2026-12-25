package service

import (
    "strings"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

// AdminRefundRequestReceipt is positive evidence of the exact committed
// request. Absence is not proof of failure: a concurrent POST may commit
// later. No amount, remark, digest, or other admin identity is returned.
type AdminRefundRequestReceipt struct {
    RequestID string `json:"request_id"`
    OrderID uint `json:"order_id"`
    RefundRecordID uint `json:"refund_record_id"`
}

func (s *OrderRefundService) GetAdminRefundRequestReceipt(adminID, orderID uint, requestID string) (*AdminRefundRequestReceipt, error) {
    if adminID == 0 || orderID == 0 || strings.TrimSpace(requestID) == "" {
        return nil, ErrAdminRefundRequestInvalid
    }
    meta, err := newAdminRefundIdentity(adminID, orderID, requestID, "", "", decimal.Zero)
    if err != nil { return nil, err }
    if s == nil || s.orderRepo == nil { return nil, ErrOrderFetchFailed }
    var receipt *AdminRefundRequestReceipt
    err = s.orderRepo.Transaction(func(tx *gorm.DB) error {
        var record models.OrderRefundRecord
        // Match both the authenticated actor's opaque key and the exact
        // target order, with normal soft-delete scopes on both tables.
        result := tx.Model(&models.OrderRefundRecord{}).
            Select("order_refund_records.id, order_refund_records.order_id, order_refund_records.user_id, order_refund_records.type, order_refund_records.amount, order_refund_records.request_digest, order_refund_records.wallet_transaction_id").
            Joins("JOIN orders ON orders.id = order_refund_records.order_id AND orders.deleted_at IS NULL").
            Where("order_refund_records.request_key = ? AND order_refund_records.order_id = ?", meta.key, orderID).
            Limit(1).Find(&record)
        if result.Error != nil { return result.Error }
        if result.RowsAffected == 0 { return nil }
        if record.ID == 0 || record.RequestDigest == "" { return ErrAdminRefundRequestConflict }
        switch record.Type {
        case constants.OrderRefundTypeWallet:
            if _, err := replayRefundWalletTransaction(tx, &record); err != nil { return err }
        case constants.OrderRefundTypeManual:
            if record.WalletTransactionID != nil { return ErrAdminRefundRequestConflict }
        default: return ErrAdminRefundRequestConflict
        }
        receipt = &AdminRefundRequestReceipt{RequestID: strings.ToLower(strings.TrimSpace(requestID)), OrderID: orderID, RefundRecordID: record.ID}
        return nil
    })
    if err != nil { return nil, err }
    return receipt, nil
}
