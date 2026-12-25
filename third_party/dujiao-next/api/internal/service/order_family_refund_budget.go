package service

import (
    "sort"
    "strings"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

type lockedRefundFamily struct{
    root,target *models.Order
    refunded decimal.Decimal
}

// All actual refund writes store direct refunded_amount only on their order.
// Parent status propagation does not allocate money to children. Lock the
// family before summing all direct amounts, so neither refund entry point can
// independently consume the same remaining principal.
func lockOrderRefundFamily(repo *repository.GormOrderRepository,orderID uint)(*lockedRefundFamily,error){
    before,err:=repo.GetByID(orderID)
    if err!=nil{return nil,err}
    if before==nil{return nil,ErrOrderNotFound}
    rootID:=before.ID
    if before.ParentID!=nil{rootID=*before.ParentID}
    root,err:=repo.GetByIDForUpdateWithChildren(rootID)
    if err!=nil{return nil,err}
    if root==nil||root.ParentID!=nil||root.UserID!=before.UserID||root.Currency!=before.Currency||root.PaidAt==nil||root.TotalAmount.Decimal.Round(2).LessThanOrEqual(decimal.Zero)||root.Status==constants.OrderStatusCanceled{return nil,ErrOrderStatusInvalid}
    if root.UserID==0&&(root.GuestEmail!=before.GuestEmail||root.GuestPassword!=before.GuestPassword){return nil,ErrOrderStatusInvalid}
    result:=&lockedRefundFamily{root:root,target:root,refunded:root.RefundedAmount.Decimal.Round(2)}
    if result.refunded.IsNegative(){return nil,ErrOrderStatusInvalid}
    sort.Slice(root.Children,func(i,j int)bool{return root.Children[i].ID<root.Children[j].ID})
    for i:=range root.Children{
        child,err:=repo.GetByIDForUpdateWithChildren(root.Children[i].ID)
        if err!=nil{return nil,err}
        if child==nil||child.ParentID==nil||*child.ParentID!=root.ID||len(child.Children)!=0||child.UserID!=root.UserID||child.Currency!=root.Currency{return nil,ErrOrderStatusInvalid}
        if child.UserID==0&&(child.GuestEmail!=root.GuestEmail||child.GuestPassword!=root.GuestPassword){return nil,ErrOrderStatusInvalid}
        refunded:=child.RefundedAmount.Decimal.Round(2)
        if refunded.IsNegative(){return nil,ErrOrderStatusInvalid}
        result.refunded=result.refunded.Add(refunded).Round(2)
        if child.ID==before.ID{result.target=child}
    }
    target:=result.target
    if !sameRefundFamilyTarget(before,target)||target.Status==constants.OrderStatusCanceled||strings.TrimSpace(target.Status)==constants.OrderStatusPendingPayment{return nil,ErrOrderStatusInvalid}
    return result,nil
}
func sameRefundFamilyTarget(before,current *models.Order)bool{
    return before!=nil&&current!=nil&&before.ID==current.ID&&before.OrderNo==current.OrderNo&&before.UserID==current.UserID&&
        (before.ParentID==nil)==(current.ParentID==nil)&&(before.ParentID==nil||*before.ParentID==*current.ParentID)&&
        (before.UserID!=0||(before.GuestEmail==current.GuestEmail&&before.GuestPassword==current.GuestPassword))
}
