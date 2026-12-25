package service

import (
    "errors"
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

func TestCIPostgresOrderFamilyRefundSharedBudget(t *testing.T){
    for _,callers:=range []int{8,16}{
        t.Run(fmt.Sprintf("callers-%d",callers),func(t *testing.T){
            db:=testsupport.OpenIsolatedPostgres(t,&models.User{},&models.Order{},&models.OrderItem{},&models.Fulfillment{},&models.WalletAccount{},&models.WalletTransaction{},&models.OrderRefundRecord{})
            createTestUser(t,db,861)
            orders:=repository.NewOrderRepository(db)
            records:=repository.NewOrderRefundRecordRepository(db)
            users:=repository.NewUserRepository(db)
            wallet:=NewWalletService(repository.NewWalletRepository(db),orders,records,users,nil,nil)
            manual:=NewOrderRefundService(orders,users,records,nil,nil)
            root:=createTestOrder(t,db,861,"ci-refund-root",decimal.NewFromInt(100))
            a:=createTestOrder(t,db,861,"ci-refund-a",decimal.NewFromInt(60))
            b:=createTestOrder(t,db,861,"ci-refund-b",decimal.NewFromInt(40))
            now:=time.Now()
            for _,order:=range []*models.Order{root,a,b}{
                fields:=map[string]interface{}{"status":constants.OrderStatusCompleted,"paid_at":now}
                if order.ID!=root.ID{fields["parent_id"]=root.ID}
                if err:=db.Model(order).Updates(fields).Error;err!=nil{t.Fatal(err)}
            }
            amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(20))
            ids:=[]uint{root.ID,a.ID,b.ID}
            type result struct{wallet bool;err error}
            done:=make(chan result,callers)
            start:=make(chan struct{})
            var ready sync.WaitGroup;ready.Add(callers)
            for i:=0;i<callers;i++{go func(i int){ready.Done();<-start
                id:=ids[i%len(ids)]
                viaWallet:=i%2==0
                if viaWallet{_,_,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{OrderID:id,Amount:amount,Remark:"synthetic"});done<-result{true,err};return}
                _,_,err:=manual.AdminManualRefund(AdminManualRefundInput{OrderID:id,Amount:amount,Remark:"synthetic"});done<-result{false,err}
            }(i)}
            ready.Wait();close(start)
            success,walletSuccess:=0,0
            for i:=0;i<callers;i++{r:=<-done
                if r.err==nil{success++;if r.wallet{walletSuccess++};continue}
                if !errors.Is(r.err,ErrWalletRefundExceeded){t.Errorf("unexpected concurrent refund result: %v",r.err)}
            }
            if success!=5{t.Fatalf("exactly five 20-unit refunds expected, got %d",success)}
            var rows []models.OrderRefundRecord
            if err:=db.Find(&rows).Error;err!=nil{t.Fatal(err)}
            total:=decimal.Zero
            for _,r:=range rows{total=total.Add(r.Amount.Decimal)}
            if len(rows)!=5||!total.Equal(decimal.NewFromInt(100)){t.Fatalf("refund records do not equal family principal: %d/%s",len(rows),total)}
            var ledger []models.WalletTransaction
            if err:=db.Find(&ledger).Error;err!=nil{t.Fatal(err)}
            if len(ledger)!=walletSuccess{t.Fatal("wallet ledger not equal to accepted wallet refunds")}
            if walletSuccess>0{
                var account models.WalletAccount
                if err:=db.Where("user_id=?",uint(861)).First(&account).Error;err!=nil{t.Fatal(err)}
                if !account.Balance.Decimal.Equal(decimal.NewFromInt(int64(walletSuccess*20))){t.Fatal("wallet credit does not equal committed wallet refunds")}
            }
            var current models.Order
            if err:=db.First(&current,root.ID).Error;err!=nil||current.Status!=constants.OrderStatusRefunded{t.Fatal("full family state was not committed")}
            t.Logf("%d mixed parent/child concurrent manual and wallet fixture requests: 5 committed, %d rejected; total=100, wallet winners=%d",callers,callers-5,walletSuccess)
        })
    }
}
