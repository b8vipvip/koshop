package service

import (
    "fmt"
    "sync"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/testsupport"
    "github.com/shopspring/decimal"
)

func TestCIPostgresAdminRefundSameRequestReplay(t *testing.T){
    for _,callers:=range []int{8,16}{
        t.Run(fmt.Sprintf("callers-%d",callers),func(t *testing.T){
            db:=testsupport.OpenIsolatedPostgres(t,&models.User{},&models.Order{},&models.OrderItem{},&models.Fulfillment{},&models.WalletAccount{},&models.WalletTransaction{},&models.OrderRefundRecord{})
            createTestUser(t,db,861)
            orders:=repository.NewOrderRepository(db)
            svc:=NewWalletService(repository.NewWalletRepository(db),orders,repository.NewOrderRefundRecordRepository(db),repository.NewUserRepository(db),nil,nil)
            order:=createTestOrder(t,db,861,"ci-idem-refund",decimal.NewFromInt(100))
            if err:=db.Model(order).Updates(map[string]interface{}{"paid_at":time.Now(),"status":constants.OrderStatusCompleted}).Error;err!=nil{t.Fatal(err)}
            input:=AdminRefundToWalletInput{AdminID:11,RequestID:"7f16f8a3-0c35-4d05-a3fc-bb39418710a1",OrderID:order.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Remark:"fixture"}
            type result struct{record,txn uint;replayed bool;err error}
            start:=make(chan struct{});done:=make(chan result,callers);var ready sync.WaitGroup;ready.Add(callers)
            for i:=0;i<callers;i++{go func(){ready.Done();<-start
                _,txn,record,err:=svc.AdminRefundToWallet(input)
                r:=result{err:err};if txn!=nil{r.txn=txn.ID};if record!=nil{r.record=record.ID;r.replayed=record.RequestReplay};done<-r
            }()}
            ready.Wait();close(start)
            var recordID,txnID uint;fresh:=0
            for i:=0;i<callers;i++{
                r:=<-done;if r.err!=nil||r.record==0||r.txn==0{t.Fatalf("replay failed: %v",r.err)}
                if recordID==0{recordID=r.record;txnID=r.txn}
                if r.record!=recordID||r.txn!=txnID{t.Fatal("same ID returned different receipts")}
                if !r.replayed{fresh++}
            }
            if fresh!=1{t.Fatalf("expected exactly one new refund, got %d",fresh)}
            var n,ledger int64
            if err:=db.Model(&models.OrderRefundRecord{}).Count(&n).Error;err!=nil||n!=1{t.Fatal("duplicate refund records")}
            if err:=db.Model(&models.WalletTransaction{}).Count(&ledger).Error;err!=nil||ledger!=1{t.Fatal("duplicate wallet transactions")}
            var acc models.WalletAccount
            if err:=db.Where("user_id=?",uint(861)).First(&acc).Error;err!=nil||acc.Balance.StringFixed(2)!="20.00"{t.Fatal("wallet balance changed more than once")}
            t.Logf("%d concurrent same-ID synthetic refunds: one committed, %d exact replays, balance=20",callers,callers-1)
        })
    }
}
