package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/shopspring/decimal"
)

func TestDistinctLateSuccessRequiresReconciliationWithoutOrderMutation(t *testing.T){
    for _,state:=range []string{constants.OrderStatusPaid,constants.OrderStatusCompleted,constants.OrderStatusCanceled,constants.OrderStatusRefunded,constants.OrderStatusPartiallyRefunded}{
        t.Run(state,func(t *testing.T){
            svc,db:=setupPaymentServiceWalletTest(t)
            createTestUser(t,db,902)
            order:=createTestOrder(t,db,902,"terminal-"+state,decimal.NewFromInt(50))
            if err:=db.Model(order).Update("status",state).Error;err!=nil{t.Fatal(err)}
            first:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(50)),Currency:"CNY",Status:constants.PaymentStatusSuccess,ProviderRef:"original-accounted"}
            late:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:first.Amount,Currency:"CNY",Status:constants.PaymentStatusExpired}
            if err:=db.Create(first).Error;err!=nil{t.Fatal(err)}
            if err:=db.Create(late).Error;err!=nil{t.Fatal(err)}
            input:=PaymentCallbackInput{PaymentID:late.ID,ChannelID:1,OrderNo:order.OrderNo,Status:constants.PaymentStatusSuccess,Amount:late.Amount,Currency:"CNY",ProviderRef:"late-receipt",Payload:models.JSON{"status":"success"}}
            want:="order_terminal_or_unavailable"
            if state==constants.OrderStatusPaid||state==constants.OrderStatusCompleted{want="order_already_funded"}
            updated,err:=svc.HandleCallback(input)
            if err!=nil||updated==nil||!updated.ReconciliationRequired||updated.ReconciliationReason!=want||updated.Status!=constants.PaymentStatusPending||updated.ProviderRef!="late-receipt"{t.Fatalf("verified late funds not durably held: %v",err)}
            if _,err:=svc.HandleCallback(input);err!=nil{t.Fatal(err)}
            if _,err:=svc.CapturePayment(CapturePaymentInput{PaymentID:late.ID});!errors.Is(err,ErrPaymentInProgress){t.Fatal("reconciliation hold did not block further capture")}
            var current models.Order
            if err:=db.First(&current,order.ID).Error;err!=nil{t.Fatal(err)}
            if current.Status!=state{t.Fatal("terminal order changed")}
            var n int64
            if err:=db.Model(&models.Payment{}).Where("order_id = ? AND status = ?",order.ID,constants.PaymentStatusSuccess).Count(&n).Error;err!=nil||n!=1{t.Fatal("extra receipt marked as accounted")}
            if err:=db.Model(&models.WalletTransaction{}).Count(&n).Error;err!=nil||n!=0{t.Fatal("unexpected financial mutation")}
        })
    }
}

func TestTwoSuccessfulAttemptsOnlyOneAccountsForPendingOrder(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    createTestUser(t,db,903)
    order:=createTestOrder(t,db,903,"two-attempts",decimal.NewFromInt(50))
    for i:=0;i<2;i++{
        p:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(50)),Currency:"CNY",Status:constants.PaymentStatusPending,OrderNetAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(50)),OrderNetCurrency:"CNY"}
        if err:=db.Create(p).Error;err!=nil{t.Fatal(err)}
        result,err:=svc.HandleCallback(PaymentCallbackInput{PaymentID:p.ID,ChannelID:1,OrderNo:order.OrderNo,Status:constants.PaymentStatusSuccess,Amount:p.Amount,Currency:"CNY"})
        if err!=nil||result==nil{t.Fatal(err)}
        if i==0&&(result.Status!=constants.PaymentStatusSuccess||result.ReconciliationRequired){t.Fatal("valid first payment did not account")}
        if i==1&&(result.Status!=constants.PaymentStatusPending||!result.ReconciliationRequired||result.ReconciliationReason!="order_already_funded"){t.Fatal("distinct late receipt was not held")}
    }
    var current models.Order
    if err:=db.First(&current,order.ID).Error;err!=nil||current.Status!=constants.OrderStatusPaid{t.Fatal("paid order changed")}
}
