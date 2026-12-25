package service

import (
    "context"
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/payment/provider"
)

type captureScopeFixture struct{ calls int; reference string }
func (f *captureScopeFixture) Type() string {return "synthetic"}
func (f *captureScopeFixture) ValidateConfig(models.JSON,string)error{return nil}
func (f *captureScopeFixture) CreatePayment(context.Context,models.JSON,provider.CreateInput)(*provider.CreateResult,error){return nil,errors.New("must not create payment")}
func (f *captureScopeFixture) QueryPayment(_ context.Context,_ models.JSON,ref string)(*provider.QueryResult,error){
    f.calls++;f.reference=ref;return nil,nil // malformed result, must not mutate local payment
}

func TestCaptureNeverUsesLocalPlaceholderAsRemoteReceipt(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    tests:=[]struct{name,channelType,status,ref,gateway,wantRef string;wantErr error}{
        {"paypal-before-receipt",constants.PaymentChannelTypePaypal,constants.PaymentStatusInitiated,"DJP-fixture","DJP-fixture","",ErrPaymentInProgress},
        {"paypal-placeholder-pending",constants.PaymentChannelTypePaypal,constants.PaymentStatusPending,"DJP-fixture","DJP-fixture","",ErrPaymentInProgress},
        {"paypal-expired-no-capture",constants.PaymentChannelTypePaypal,constants.PaymentStatusExpired,"synthetic-remote-id","DJP-fixture","",ErrPaymentStatusInvalid},
        {"stripe-before-receipt",constants.PaymentChannelTypeStripe,constants.PaymentStatusInitiated,"DJP-fixture","DJP-fixture","",ErrPaymentInProgress},
        {"stripe-unknown-prefix",constants.PaymentChannelTypeStripe,constants.PaymentStatusPending,"business-reference","","",ErrPaymentInProgress},
        {"stripe-verified-ref",constants.PaymentChannelTypeStripe,constants.PaymentStatusPending,"cs_fixture","DJP-fixture","cs_fixture",ErrPaymentGatewayResponseInvalid},
        {"wechat-reserved-merchant-order",constants.PaymentChannelTypeWechat,constants.PaymentStatusInitiated,"DJP-fixture","DJP-fixture","DJP-fixture",ErrPaymentGatewayResponseInvalid},
        {"wechat-keeps-merchant-order-after-provider-reference",constants.PaymentChannelTypeWechat,constants.PaymentStatusPending,"transaction-fixture","DJP-fixture","DJP-fixture",ErrPaymentGatewayResponseInvalid},
        {"wechat-unprepared",constants.PaymentChannelTypeWechat,constants.PaymentStatusInitiated,"","","",ErrPaymentInProgress},
    }
    for _,tc:=range tests{t.Run(tc.name,func(t *testing.T){
        channel:=&models.PaymentChannel{ProviderType:constants.PaymentProviderOfficial,ChannelType:tc.channelType,InteractionMode:constants.PaymentInteractionQR}
        if err:=db.Create(channel).Error;err!=nil{t.Fatal(err)}
        payment:=&models.Payment{OrderID:123,ChannelID:channel.ID,ProviderType:channel.ProviderType,ChannelType:channel.ChannelType,Status:tc.status,ProviderRef:tc.ref,GatewayOrderNo:tc.gateway,Currency:"CNY"}
        if err:=db.Create(payment).Error;err!=nil{t.Fatal(err)}
        adapter:=&captureScopeFixture{}
        svc.paymentProviderRegistry.Register(channel.ProviderType,channel.ChannelType,adapter)
        result,err:=svc.CapturePayment(CapturePaymentInput{PaymentID:payment.ID})
        if result!=nil||!errors.Is(err,tc.wantErr){t.Fatalf("unexpected query result: %v",err)}
        expectedCalls:=0;if tc.wantRef!=""{expectedCalls=1}
        if adapter.calls!=expectedCalls||adapter.reference!=tc.wantRef{t.Fatalf("wrong query destination: calls=%d",adapter.calls)}
        var current models.Payment
        if err:=db.First(&current,payment.ID).Error;err!=nil||current.Status!=tc.status||current.ProviderRef!=tc.ref||current.GatewayOrderNo!=tc.gateway{t.Fatal("uncertain query changed durable payment")}
    })}
}
