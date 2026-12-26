package service

import (
	"errors"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/payment/provider"
)

func TestSupportsBlindWebhookCandidateMatching(t *testing.T) {
	cases := []struct {
		channelType string
		want        bool
	}{
		{constants.PaymentChannelTypeWechat, true},
		{constants.PaymentChannelTypeStripe, true},
		{constants.PaymentChannelTypePaypal, false},
		{constants.PaymentChannelTypeAlipay, false},
		{"", false},
		{"  WECHAT  ", true},
	}
	for _, tc := range cases {
		if got := supportsBlindWebhookCandidateMatching(tc.channelType); got != tc.want {
			t.Fatalf("channelType=%q: got %v, want %v", tc.channelType, got, tc.want)
		}
	}
}

// TestHandleWechatWebhookFallbackNoCandidate 验证 channel_id 为 0 且没有任何 active wechat
// channel 时,wechat webhook 返回 ErrPaymentChannelNotFound(而非 ErrPaymentInvalid);
// 这是相对 67bbc47 重构后回归行为(硬性拒绝 channel_id==0)的关键修复。
func TestHandleWechatWebhookFallbackNoCandidate(t *testing.T) {
	svc, _ := setupPaymentServiceWalletTest(t)

	_, _, err := svc.HandleWechatWebhook(WebhookCallbackInput{
		ChannelID: 0,
		Body:      []byte(`{"resource":{}}`),
		Headers:   map[string]string{},
	})
	if !errors.Is(err, ErrPaymentChannelNotFound) {
		t.Fatalf("expected ErrPaymentChannelNotFound for empty wechat candidate list, got: %v", err)
	}
}

// TestHandlePaypalWebhookRequiresChannelID 验证 paypal webhook 必须带 channel_id,
// 不具备盲匹配能力;channel_id==0 直接走 ErrPaymentInvalid。
func TestHandlePaypalWebhookRequiresChannelID(t *testing.T) {
	svc, _ := setupPaymentServiceWalletTest(t)

	_, _, err := svc.HandlePaypalWebhook(WebhookCallbackInput{
		ChannelID: 0,
		Body:      []byte(`{}`),
		Headers:   map[string]string{},
	})
	if !errors.Is(err, ErrPaymentInvalid) {
		t.Fatalf("expected ErrPaymentInvalid for paypal without channel_id, got: %v", err)
	}
}


func TestFindWebhookPaymentRejectsConflictingSignedIdentifiers(t *testing.T) {
	svc, db := setupPaymentServiceWalletTest(t)
	first := &models.Payment{
		OrderID: 101, ChannelID: 7, GatewayOrderNo: "gateway-order-first",
		ProviderRef: "provider-ref-first", Status: constants.PaymentStatusPending,
	}
	second := &models.Payment{
		OrderID: 202, ChannelID: 7, GatewayOrderNo: "gateway-order-second",
		ProviderRef: "provider-ref-second", Status: constants.PaymentStatusPending,
	}
	if err := db.Create(first).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(second).Error; err != nil {
		t.Fatal(err)
	}

	_, err := svc.findWebhookPayment(7, &provider.WebhookResult{
		OrderNo: "gateway-order-first", ProviderRef: "provider-ref-second",
	})
	if !errors.Is(err, ErrPaymentInvalid) {
		t.Fatalf("conflicting order number/provider reference: got %v, want ErrPaymentInvalid", err)
	}

	_, err = svc.findWebhookPayment(7, &provider.WebhookResult{
		OrderNo: "gateway-order-first", ProviderRef: "provider-ref-first",
	})
	if err != nil {
		t.Fatalf("matching identifiers should resolve: %v", err)
	}
}
