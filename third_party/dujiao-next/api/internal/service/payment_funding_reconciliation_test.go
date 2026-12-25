package service

import(
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/shopspring/decimal"
)

func TestLateProviderSuccessAfterWalletRefundRequiresReconciliation(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    createTestUser(t,db,901)
    order:=createTestOrder(t,db,901,"ci-funding",decimal.NewFromInt(100))
    if err:=db.Model(&models.Order{}).Where("id = ?",order.ID).Updates(map[string]interface{}{"wallet_paid_amount":models.NewMoneyFromDecimal(decimal.NewFromInt(20)),"online_paid_amount":models.NewMoneyFromDecimal(decimal.NewFromInt(80))}).Error;err!=nil{t.Fatal(err)}
    account:=&models.WalletAccount{UserID:901,Balance:models.NewMoneyFromDecimal(decimal.Zero)}
    if err:=db.Create(account).Error;err!=nil{t.Fatal(err)}
    payment:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(80)),Currency:"CNY",Status:constants.PaymentStatusPending,OrderNetAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(80)),OrderNetCurrency:"CNY"}
    if err:=db.Create(payment).Error;err!=nil{t.Fatal(err)}
    receipt:=PaymentCallbackInput{PaymentID:payment.ID,ChannelID:payment.ChannelID,OrderNo:order.OrderNo,Status:constants.PaymentStatusFailed,Amount:payment.Amount,Currency:"CNY"}
    if result,err:=svc.HandleCallback(receipt);err!=nil||result==nil||result.Status!=constants.PaymentStatusFailed{t.Fatalf("failure not recorded: %v",err)}
    receipt.Status=constants.PaymentStatusSuccess
    receipt.ProviderRef="ci-observed-success"
    receipt.Payload=models.JSON{"status":"success"}
    if result,err:=svc.HandleCallback(receipt);err!=nil||result==nil||!result.ReconciliationRequired||result.Status!=constants.PaymentStatusPending{t.Fatalf("underfunded success not held: %v",err)}
    if _,err:=svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,UseBalance:true});!errors.Is(err,ErrPaymentInProgress){t.Fatalf("new charge not fenced: %v",err)}
    if _,err:=svc.CapturePayment(CapturePaymentInput{PaymentID:payment.ID});!errors.Is(err,ErrPaymentInProgress){t.Fatalf("held capture not fenced: %v",err)}
    if _,err:=svc.HandleCallback(receipt);err!=nil{t.Fatal(err)}
    var current models.Order
    if err:=db.First(&current,order.ID).Error;err!=nil||current.Status!=constants.OrderStatusPendingPayment||!current.WalletPaidAmount.Decimal.IsZero(){t.Fatal("underfunded order falsely paid")}
    var balance models.WalletAccount
    if err:=db.First(&balance,account.ID).Error;err!=nil||!balance.Balance.Decimal.Equal(decimal.NewFromInt(20)){t.Fatal("wallet refund missing or re-debited")}
    var count int64
    if err:=db.Model(&models.Payment{}).Where("order_id = ?",order.ID).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate payment created")}
    var credit models.WalletTransaction
    if err:=db.Where("order_id = ?",order.ID).First(&credit).Error;err!=nil||credit.Direction!=constants.WalletTxnDirectionIn||!credit.Amount.Decimal.Equal(decimal.NewFromInt(20)){t.Fatal("expected one refund observation")}
    if err:=db.Model(&models.WalletTransaction{}).Where("order_id = ?",order.ID).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate wallet mutation")}
    // Even if another process expires a held row, the reconciliation flag
    // retains its outstanding reservation.
    if err:=db.Model(&models.Payment{}).Where("id = ?",payment.ID).UpdateColumn("status",constants.PaymentStatusExpired).Error;err!=nil{t.Fatal(err)}
    if _,err:=svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,UseBalance:true});!errors.Is(err,ErrPaymentInProgress){t.Fatal("expired held receipt did not block a fresh charge")}
}
func TestCallbackFundingUsesOriginalOrderCurrencyNet(t *testing.T){
    order:=&models.Order{Currency:"CNY",TotalAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),WalletPaidAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(20))}
    payment:=&models.Payment{OrderNetCurrency:"CNY",OrderNetAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(80)),Currency:"USD",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(12)),Status:constants.PaymentStatusExpired}
    if !callbackFundsCurrentOrder(payment,order){t.Fatal("converted attempt lost original funding proof")}
    order.WalletPaidAmount=models.NewMoneyFromDecimal(decimal.Zero)
    if callbackFundsCurrentOrder(payment,order){t.Fatal("refunded wallet component ignored")}
    payment.OrderNetCurrency=""
    if callbackFundsCurrentOrder(payment,order){t.Fatal("unproven legacy converted late success accepted")}
}
