package service

import (
    "errors"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

// AdminRefundableAmount is an advisory current family snapshot for the
// existing admin order detail. The actual refund transaction must still
// validate the same principal immediately before committing any write.
func (s *OrderRefundService) AdminRefundableAmount(orderID uint)(models.Money,error){
    zero:=models.NewMoneyFromDecimal(decimal.Zero)
    if s==nil||s.orderRepo==nil||orderID==0{return zero,ErrOrderNotFound}
    result:=decimal.Zero
    err:=s.orderRepo.Transaction(func(tx *gorm.DB)error{
        family,err:=lockOrderRefundFamily(s.orderRepo.WithTx(tx),orderID)
        if errors.Is(err,ErrOrderStatusInvalid){return nil}
        if err!=nil{return err}
        target:=family.target
        if target.PaidAt==nil||target.Status==constants.OrderStatusRefunded||family.root.Status==constants.OrderStatusRefunded{return nil}
        direct:=target.TotalAmount.Decimal.Round(2).Sub(target.RefundedAmount.Decimal.Round(2)).Round(2)
        shared:=family.root.TotalAmount.Decimal.Round(2).Sub(family.refunded).Round(2)
        result=decimal.Max(decimal.Min(direct,shared),decimal.Zero)
        return nil
    })
    if err!=nil{return zero,err}
    return models.NewMoneyFromDecimal(result),nil
}
