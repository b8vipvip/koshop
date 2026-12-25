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

func TestAdminRefundRequestReceiptOnlyExactCommittedActorAndOrder(t *testing.T) {
    wallet, db := setupWalletServiceTest(t)
    createTestUser(t,db,861)
    root:=createTestOrder(t,db,861,"receipt-read",decimal.NewFromInt(100))
    other:=createTestOrder(t,db,861,"receipt-read-other",decimal.NewFromInt(100))
    for _,o:=range []*models.Order{root,other}{
        if err:=db.Model(o).Updates(map[string]interface{}{"paid_at":time.Now(),"status":constants.OrderStatusCompleted}).Error;err!=nil{t.Fatal(err)}
    }
    svc:=NewOrderRefundService(repository.NewOrderRepository(db),repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),nil,nil)
    key:="7f16f8a3-0c35-4d05-a3fc-bb39418710a3"
    manualKey:="7f16f8a3-0c35-4d05-a3fc-bb39418710a4"
    assertNone:=func(actor,order uint,id string){
        t.Helper()
        got,err:=svc.GetAdminRefundRequestReceipt(actor,order,id)
        if err!=nil||got!=nil{t.Fatalf("unexpected receipt: %#v %v",got,err)}
    }
    assertNone(11,root.ID,key)
    _,txn,rec,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{AdminID:11,RequestID:key,OrderID:root.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Remark:"fixture"})
    if err!=nil||rec==nil||txn==nil{t.Fatal(err)}
    assertNone(12,root.ID,key)
    assertNone(11,other.ID,key)
    assertNone(11,root.ID,manualKey)
    for _,bad:=range []string{""," ","not-a-uuid","00000000-0000-0000-0000-000000000000"}{
        if _,err:=svc.GetAdminRefundRequestReceipt(11,root.ID,bad);!errors.Is(err,ErrAdminRefundRequestInvalid){t.Fatalf("bad ID %q: %v",bad,err)}
    }
    if _,err:=svc.GetAdminRefundRequestReceipt(0,root.ID,key);!errors.Is(err,ErrAdminRefundRequestInvalid){t.Fatalf("zero actor: %v",err)}
    got,err:=svc.GetAdminRefundRequestReceipt(11,root.ID,key)
    if err!=nil||got==nil||got.RequestID!=key||got.RefundRecordID!=rec.ID||got.OrderID!=root.ID{t.Fatalf("exact receipt: %#v %v",got,err)}
    _,manual,err:=svc.AdminManualRefund(AdminManualRefundInput{AdminID:11,RequestID:manualKey,OrderID:root.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(80)),Remark:"fixture"})
    if err!=nil||manual==nil{t.Fatal(err)}
    got,err=svc.GetAdminRefundRequestReceipt(11,root.ID,key)
    if err!=nil||got==nil||got.RefundRecordID!=rec.ID{t.Fatalf("prior wallet receipt after full refund: %#v %v",got,err)}
    got,err=svc.GetAdminRefundRequestReceipt(11,root.ID,manualKey)
    if err!=nil||got==nil||got.RefundRecordID!=manual.ID{t.Fatalf("manual receipt: %#v %v",got,err)}
    var count,ledger int64
    if err:=db.Model(&models.OrderRefundRecord{}).Count(&count).Error;err!=nil||count!=2{t.Fatalf("read changed refund count %d %v",count,err)}
    if err:=db.Model(&models.WalletTransaction{}).Count(&ledger).Error;err!=nil||ledger!=1{t.Fatalf("read changed wallet ledger %d %v",ledger,err)}
    if err:=db.Delete(rec).Error;err!=nil{t.Fatal(err)}
    assertNone(11,root.ID,key)
    if err:=db.Delete(root).Error;err!=nil{t.Fatal(err)}
    assertNone(11,root.ID,manualKey)
}

func TestAdminRefundReceiptReadRejectsBrokenWalletReceipt(t *testing.T){
    wallet,db:=setupWalletServiceTest(t)
    createTestUser(t,db,861)
    root:=createTestOrder(t,db,861,"receipt-broken",decimal.NewFromInt(50))
    if err:=db.Model(root).Updates(map[string]interface{}{"paid_at":time.Now(),"status":constants.OrderStatusCompleted}).Error;err!=nil{t.Fatal(err)}
    key:="7f16f8a3-0c35-4d05-a3fc-bb39418710a5"
    _,txn,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{AdminID:11,RequestID:key,OrderID:root.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Remark:"fixture"})
    if err!=nil||txn==nil{t.Fatal(err)}
    if err:=db.Delete(txn).Error;err!=nil{t.Fatal(err)}
    svc:=NewOrderRefundService(repository.NewOrderRepository(db),repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),nil,nil)
    if got,err:=svc.GetAdminRefundRequestReceipt(11,root.ID,key);err==nil||got!=nil{t.Fatalf("broken receipt accepted: %#v %v",got,err)}
}
