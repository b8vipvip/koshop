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

func TestAdminRefundFamilyBudgetSharedAcrossWalletAndManual(t *testing.T){
    for _,scenario:=range []string{"child-then-root","root-then-child","siblings","canceled-root","mismatched-child","exact-family-full","preserve-full-child"}{
        t.Run(scenario,func(t *testing.T){
            wallet,db:=setupWalletServiceTest(t)
            createTestUser(t,db,861);createTestUser(t,db,862)
            manual:=NewOrderRefundService(repository.NewOrderRepository(db),repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),nil,nil)
            root:=createTestOrder(t,db,861,"root-"+scenario,decimal.NewFromInt(100))
            a:=createTestOrder(t,db,861,"a-"+scenario,decimal.NewFromInt(60))
            b:=createTestOrder(t,db,861,"b-"+scenario,decimal.NewFromInt(40))
            now:=time.Now()
            for _,o:=range []*models.Order{root,a,b}{
                fields:=map[string]interface{}{"status":constants.OrderStatusCompleted,"paid_at":now}
                if o.ID!=root.ID{fields["parent_id"]=root.ID}
                if err:=db.Model(o).Updates(fields).Error;err!=nil{t.Fatal(err)}
            }
            refund:=func(id uint,amount int64,viaWallet bool)error{
                money:=models.NewMoneyFromDecimal(decimal.NewFromInt(amount))
                if viaWallet{_,_,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{OrderID:id,Amount:money,Remark:"synthetic fixture"});return err}
                _,_,err:=manual.AdminManualRefund(AdminManualRefundInput{OrderID:id,Amount:money,Remark:"synthetic fixture"});return err
            }
            valid:=func(id uint,amount int64,wallet bool){t.Helper();if err:=refund(id,amount,wallet);err!=nil{t.Fatal(err)}}
            var wantRecords int64;wantTotal:=int64(0);var err error
            switch scenario{
            case "child-then-root":valid(a.ID,60,true);wantRecords=1;wantTotal=60;err=refund(root.ID,41,false)
            case "root-then-child":valid(root.ID,70,false);wantRecords=1;wantTotal=70;err=refund(a.ID,31,true)
            case "siblings":valid(root.ID,30,true);valid(a.ID,50,false);wantRecords=2;wantTotal=80;err=refund(b.ID,21,true)
            case "canceled-root":
                if err:=db.Model(root).Update("status",constants.OrderStatusCanceled).Error;err!=nil{t.Fatal(err)}
                err=refund(a.ID,1,true)
            case "mismatched-child":
                if err:=db.Model(b).Update("user_id",862).Error;err!=nil{t.Fatal(err)}
                err=refund(root.ID,1,false)
            case "exact-family-full":valid(a.ID,60,true);valid(root.ID,40,false);wantRecords=2;wantTotal=100;err=refund(b.ID,1,true)
            case "preserve-full-child":valid(a.ID,60,true);valid(root.ID,10,false);wantRecords=2;wantTotal=70;err=refund(root.ID,31,true)
            }
            wantErr:=ErrWalletRefundExceeded
            if scenario=="canceled-root"||scenario=="mismatched-child"{wantErr=ErrOrderStatusInvalid}
            if !errors.Is(err,wantErr){t.Errorf("family guard expected %v, got %v",wantErr,err)}
            var records []models.OrderRefundRecord
            if err:=db.Find(&records).Error;err!=nil{t.Fatal(err)}
            total:=decimal.Zero
            for _,r:=range records{total=total.Add(r.Amount.Decimal)}
            if int64(len(records))!=wantRecords||!total.Equal(decimal.NewFromInt(wantTotal)){t.Errorf("refund ledger total=%s rows=%d, want=%d/%d",total,len(records),wantTotal,wantRecords)}
            var currentRoot,currentA models.Order
            if err:=db.First(&currentRoot,root.ID).Error;err!=nil{t.Fatal(err)}
            if err:=db.First(&currentA,a.ID).Error;err!=nil{t.Fatal(err)}
            if scenario=="exact-family-full"&&currentRoot.Status!=constants.OrderStatusRefunded{t.Error("full family was not marked refunded")}
            if scenario=="preserve-full-child"&&currentA.Status!=constants.OrderStatusRefunded{t.Error("fully refunded child regressed")}
        })
    }
}
