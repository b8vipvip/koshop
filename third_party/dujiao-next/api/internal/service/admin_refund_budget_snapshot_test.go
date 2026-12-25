package service

import (
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestAdminRefundableAmountUsesCurrentFamilyAndTarget(t *testing.T){
    _,db:=setupWalletServiceTest(t)
    createTestUser(t,db,861);createTestUser(t,db,862)
    svc:=NewOrderRefundService(repository.NewOrderRepository(db),repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),nil,nil)
    root:=createTestOrder(t,db,861,"fixture-root",decimal.NewFromInt(100))
    a:=createTestOrder(t,db,861,"fixture-child-a",decimal.NewFromInt(60))
    b:=createTestOrder(t,db,861,"fixture-child-b",decimal.NewFromInt(40))
    now:=time.Now()
    for _,order:=range []*models.Order{root,a,b}{
        fields:=map[string]interface{}{"paid_at":now,"status":constants.OrderStatusPartiallyRefunded}
        if order.ID!=root.ID{fields["parent_id"]=root.ID}
        if order.ID==root.ID{fields["refunded_amount"]=models.NewMoneyFromDecimal(decimal.NewFromInt(20))}
        if order.ID==a.ID{fields["refunded_amount"]=models.NewMoneyFromDecimal(decimal.NewFromInt(30))}
        if err:=db.Model(order).Updates(fields).Error;err!=nil{t.Fatal(err)}
    }
    check:=func(id uint,want string){
        t.Helper();amount,err:=svc.AdminRefundableAmount(id)
        if err!=nil||amount.StringFixed(2)!=want{t.Fatalf("order %d available %s want %s err=%v",id,amount.StringFixed(2),want,err)}
    }
    check(root.ID,"50.00");check(a.ID,"30.00");check(b.ID,"40.00")
    if err:=db.Model(root).Update("refunded_amount",models.NewMoneyFromDecimal(decimal.NewFromInt(60))).Error;err!=nil{t.Fatal(err)}
    check(root.ID,"10.00");check(a.ID,"10.00");check(b.ID,"10.00")
    if err:=db.Model(b).Update("user_id",862).Error;err!=nil{t.Fatal(err)}
    check(root.ID,"0.00");check(a.ID,"0.00");check(b.ID,"0.00")
    if err:=db.Model(b).Update("user_id",861).Error;err!=nil{t.Fatal(err)}
    if err:=db.Model(root).Update("status",constants.OrderStatusCanceled).Error;err!=nil{t.Fatal(err)}
    check(a.ID,"0.00");check(root.ID,"0.00")
}
