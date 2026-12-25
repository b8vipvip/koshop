package service

import (
    "errors"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestAdminRefundExplicitIdentityReplaysExactReceiptAcrossMethods(t *testing.T){
    svc,db:=setupWalletServiceTest(t)
    createTestUser(t,db,861)
    root:=createTestOrder(t,db,861,"fixture-refund",decimal.NewFromInt(100))
    second:=createTestOrder(t,db,861,"fixture-other",decimal.NewFromInt(100))
    now:=time.Now()
    for _,o:=range []*models.Order{root,second}{if err:=db.Model(o).Updates(map[string]interface{}{"paid_at":now,"status":constants.OrderStatusCompleted}).Error;err!=nil{t.Fatal(err)}}
    manual:=NewOrderRefundService(repository.NewOrderRepository(db),repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),nil,nil)
    key:="7f16f8a3-0c35-4d05-a3fc-bb39418710a1"
    input:=AdminRefundToWalletInput{AdminID:11,RequestID:key,OrderID:root.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(40)),Remark:"fixture"}
    _,txn,record,err:=svc.AdminRefundToWallet(input)
    if err!=nil||txn==nil||record==nil||record.RequestReplay{t.Fatalf("initial refund: %v",err)}
    _,again,againRecord,err:=svc.AdminRefundToWallet(input)
    if err!=nil||again==nil||againRecord==nil||again.ID!=txn.ID||againRecord.ID!=record.ID||!againRecord.RequestReplay{t.Fatalf("wallet replay was not exact: %v",err)}
    for _,scenario:=range []string{"amount","remark","order"}{
        changed:=input
        switch scenario{case "amount":changed.Amount=models.NewMoneyFromDecimal(decimal.NewFromInt(41));case "remark":changed.Remark="different";case "order":changed.OrderID=second.ID}
        if _,_,_,err:=svc.AdminRefundToWallet(changed);!errors.Is(err,ErrAdminRefundRequestConflict){t.Errorf("%s conflict got %v",scenario,err)}
    }
    if _,_,err:=manual.AdminManualRefund(AdminManualRefundInput{AdminID:11,RequestID:key,OrderID:root.ID,Amount:input.Amount,Remark:input.Remark});!errors.Is(err,ErrAdminRefundRequestConflict){t.Fatalf("cross-method reuse not blocked: %v",err)}
    remaining:=AdminManualRefundInput{AdminID:11,RequestID:"5bc5e29a-3d78-414c-b2e0-f3080397ac57",OrderID:root.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(60)),Remark:"fixture remaining"}
    _,r,err:=manual.AdminManualRefund(remaining);if err!=nil||r==nil{t.Fatal(err)}
    _,r2,err:=manual.AdminManualRefund(remaining);if err!=nil||r2==nil||r2.ID!=r.ID||!r2.RequestReplay{t.Fatalf("full refund replay failed: %v",err)}
    _,w2,rec2,err:=svc.AdminRefundToWallet(input);if err!=nil||w2==nil||rec2==nil||w2.ID!=txn.ID||rec2.ID!=record.ID{t.Fatalf("old wallet receipt after full refund: %v",err)}
    var count,ledger int64
    if err:=db.Model(&models.OrderRefundRecord{}).Count(&count).Error;err!=nil||count!=2{t.Fatalf("duplicate refund records: %d",count)}
    if err:=db.Model(&models.WalletTransaction{}).Count(&ledger).Error;err!=nil||ledger!=1{t.Fatalf("duplicate wallet transactions: %d",ledger)}
    var account models.WalletAccount
    if err:=db.Where("user_id=?",861).First(&account).Error;err!=nil||account.Balance.StringFixed(2)!="40.00"{t.Fatal("wallet moved more than once")}
}
func TestAdminRefundIdentityRollsBackFailedReceiptAndRetriesSameRequest(t *testing.T){
    svc,db:=setupWalletServiceTest(t)
    createTestUser(t,db,861)
    order:=createTestOrder(t,db,861,"fixture-failed-request",decimal.NewFromInt(50))
    if err:=db.Model(order).Updates(map[string]interface{}{"paid_at":time.Now(),"status":constants.OrderStatusCompleted}).Error;err!=nil{t.Fatal(err)}
    input:=AdminRefundToWalletInput{AdminID:11,RequestID:"7f16f8a3-0c35-4d05-a3fc-bb39418710a2",OrderID:order.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Remark:"fixture"}
    if err:=db.Exec("CREATE TRIGGER fixture_refund_record_failure BEFORE INSERT ON order_refund_records BEGIN SELECT RAISE(ABORT,'synthetic receipt failure'); END").Error;err!=nil{t.Fatal(err)}
    if _,_,_,err:=svc.AdminRefundToWallet(input);err==nil{t.Fatal("failed receipt reported success")}
    var count int64
    if err:=db.Model(&models.WalletTransaction{}).Count(&count).Error;err!=nil||count!=0{t.Fatal("failed receipt moved wallet")}
    var saved models.Order
    if err:=db.First(&saved,order.ID).Error;err!=nil||saved.RefundedAmount.StringFixed(2)!="0.00"{t.Fatal("failed receipt changed order")}
    if err:=db.Exec("DROP TRIGGER fixture_refund_record_failure").Error;err!=nil{t.Fatal(err)}
    _,txn,receipt,err:=svc.AdminRefundToWallet(input)
    if err!=nil||txn==nil||receipt==nil||receipt.RequestReplay{t.Fatalf("same-key retry failed: %v",err)}
    _,txn2,receipt2,err:=svc.AdminRefundToWallet(input)
    if err!=nil||txn2==nil||receipt2==nil||txn2.ID!=txn.ID||receipt2.ID!=receipt.ID||!receipt2.RequestReplay{t.Fatal("same-key replay changed receipt")}
}
