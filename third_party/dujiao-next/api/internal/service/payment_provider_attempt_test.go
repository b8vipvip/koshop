package service

import(
    "context"
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/payment/provider"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)
type uncertainPaymentFixture struct{calls int;onCreate func(provider.CreateInput)}
func (p *uncertainPaymentFixture)Type()string{return "synthetic"}
func (p *uncertainPaymentFixture)ValidateConfig(models.JSON,string)error{return nil}
func (p *uncertainPaymentFixture)CreatePayment(_ context.Context,_ models.JSON,in provider.CreateInput)(*provider.CreateResult,error){
    p.calls++;if p.onCreate!=nil{p.onCreate(in)}
    return nil,provider.ErrRequestFailed
}

func TestUncertainProviderCreationKeepsSingleUnsettledAttempt(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(10))
    order:=&models.Order{OrderNo:"fixture-uncertain-order",UserID:1,Status:constants.OrderStatusPendingPayment,Currency:"CNY",TotalAmount:amount,OriginalAmount:amount,OnlinePaidAmount:amount}
    if err:=db.Create(order).Error;err!=nil{t.Fatal(err)}
    channel:=&models.PaymentChannel{ProviderType:constants.PaymentProviderOfficial,ChannelType:constants.PaymentChannelTypeWechat,InteractionMode:constants.PaymentInteractionQR,IsActive:true}
    if err:=db.Create(channel).Error;err!=nil{t.Fatal(err)}
    fake:=&uncertainPaymentFixture{onCreate:func(in provider.CreateInput){
        var p models.Payment
        if err:=db.First(&p,in.PaymentID).Error;err!=nil||p.GatewayOrderNo==""||p.ProviderRef==""{t.Fatal("provider call preceded durable attempt reservation")}
    }}
    svc.paymentProviderRegistry.Register(channel.ProviderType,channel.ChannelType,fake)
    if _,err:=svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,ChannelID:channel.ID});!errors.Is(err,ErrPaymentInProgress){t.Fatalf("uncertain result: %v",err)}
    if _,err:=svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,ChannelID:channel.ID});!errors.Is(err,ErrPaymentInProgress){t.Fatal("uncertain attempt allowed another provider call")}
    if _,err:=svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,UseBalance:true});!errors.Is(err,ErrPaymentInProgress){t.Fatal("uncertain attempt allowed wallet switch")}
    var rows int64
    if err:=db.Model(&models.Payment{}).Where("order_id = ? AND status = ?",order.ID,constants.PaymentStatusInitiated).Count(&rows).Error;err!=nil||rows!=1||fake.calls!=1{t.Fatal("unresolved attempt was lost or duplicated")}
}

func TestLateProviderReceiptCannotRegressSuccessfulPayment(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(10))
    order:=&models.Order{OrderNo:"fixture-paid",UserID:1,Status:constants.OrderStatusPendingPayment,Currency:"CNY",TotalAmount:amount}
    if err:=db.Create(order).Error;err!=nil{t.Fatal(err)}
    channel:=&models.PaymentChannel{ProviderType:constants.PaymentProviderOfficial,ChannelType:constants.PaymentChannelTypeWechat,InteractionMode:constants.PaymentInteractionQR}
    if err:=db.Create(channel).Error;err!=nil{t.Fatal(err)}
    payment:=&models.Payment{OrderID:order.ID,ChannelID:channel.ID,ProviderType:channel.ProviderType,ChannelType:channel.ChannelType,InteractionMode:channel.InteractionMode,Amount:amount,Currency:"CNY",Status:constants.PaymentStatusInitiated}
    if err:=db.Create(payment).Error;err!=nil{t.Fatal(err)}
    svc.paymentProviderRegistry.Register(channel.ProviderType,channel.ChannelType,emptyProviderRefProvider{onCreate:func(input provider.CreateInput){
        if err:=db.Model(&models.Payment{}).Where("id = ?",payment.ID).Updates(map[string]interface{}{"status":constants.PaymentStatusSuccess,"provider_ref":"fixture-success","callback_at":gorm.Expr("CURRENT_TIMESTAMP")}).Error;err!=nil{t.Fatal(err)}
    }})
    if err:=svc.applyProviderPayment(CreatePaymentInput{},order,channel,payment);err!=nil{t.Fatal(err)}
    if payment.Status!=constants.PaymentStatusSuccess||payment.ProviderRef!="fixture-success"{t.Fatal("late provider response regressed terminal receipt")}
}
