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
	"gorm.io/gorm"
)

type providerAttemptRaceResult struct {
	reserved bool
	committed bool
	err error
}

func runProviderAttemptRace(t *testing.T, n int, fn func(int) providerAttemptRaceResult) []providerAttemptRaceResult {
	t.Helper()
	var ready sync.WaitGroup
	ready.Add(n)
	start := make(chan struct{})
	results := make(chan providerAttemptRaceResult, n)
	for i := 0; i < n; i++ {
		go func(i int) {
			ready.Done()
			<-start
			results <- fn(i)
		}(i)
	}
	ready.Wait()
	close(start)
	out := make([]providerAttemptRaceResult, 0, n)
	for i := 0; i < n; i++ {
		r := <-results
		if r.err != nil {
			t.Errorf("provider attempt race failed: %v", r.err)
		}
		out = append(out, r)
	}
	return out
}

func newPostgresProviderAttemptFixture(t *testing.T) (*gorm.DB, *PaymentService, *models.Order, *models.Payment) {
	t.Helper()
	db := testsupport.OpenIsolatedPostgres(t,
		&models.User{}, &models.Order{}, &models.OrderItem{}, &models.Fulfillment{},
		&models.Product{}, &models.ProductSKU{}, &models.WalletAccount{},
		&models.WalletTransaction{}, &models.WalletRechargeOrder{},
		&models.PaymentChannel{}, &models.Payment{},
	)
	user := &models.User{ID: 1, Email: "ci-provider-attempt@example.invalid", PasswordHash: "synthetic", Status: constants.UserStatusActive}
	if err := db.Create(user).Error; err != nil {
		t.Fatal(err)
	}
	amount := models.NewMoneyFromDecimal(decimal.NewFromInt(10))
	order := &models.Order{
		UserID: user.ID, OrderNo: fmt.Sprintf("ci-provider-attempt-%d", time.Now().UnixNano()),
		Status: constants.OrderStatusPendingPayment, Currency: "CNY",
		TotalAmount: amount, OriginalAmount: amount, OnlinePaidAmount: amount,
	}
	if err := db.Create(order).Error; err != nil {
		t.Fatal(err)
	}
	channel := &models.PaymentChannel{
		ProviderType: constants.PaymentProviderOfficial, ChannelType: constants.PaymentChannelTypeWechat,
		InteractionMode: constants.PaymentInteractionQR, IsActive: true,
	}
	if err := db.Create(channel).Error; err != nil {
		t.Fatal(err)
	}
	payment := &models.Payment{
		OrderID: order.ID, ChannelID: channel.ID, ProviderType: channel.ProviderType,
		ChannelType: channel.ChannelType, InteractionMode: channel.InteractionMode,
		Amount: amount, Currency: "CNY", OrderNetAmount: amount, OrderNetCurrency: "CNY",
		Status: constants.PaymentStatusInitiated,
	}
	if err := db.Create(payment).Error; err != nil {
		t.Fatal(err)
	}
	orders := repository.NewOrderRepository(db)
	wallets := repository.NewWalletRepository(db)
	svc := NewPaymentService(PaymentServiceOptions{
		OrderRepo: orders, ProductRepo: repository.NewProductRepository(db),
		ProductSKURepo: repository.NewProductSKURepository(db),
		PaymentRepo: repository.NewPaymentRepository(db),
		ChannelRepo: repository.NewPaymentChannelRepository(db),
		WalletRepo: wallets,
		WalletService: NewWalletService(wallets, orders, repository.NewOrderRefundRecordRepository(db), repository.NewUserRepository(db), nil, nil),
	})
	return db, svc, order, payment
}

func TestCIPostgresProviderAttemptReservationHasSingleWinner(t *testing.T) {
	for _, n := range []int{8, 16} {
		t.Run(fmt.Sprintf("contenders-%d", n), func(t *testing.T) {
			db, _, order, payment := newPostgresProviderAttemptFixture(t)
			repo := repository.NewPaymentRepository(db)
			results := runProviderAttemptRace(t, n, func(i int) providerAttemptRaceResult {
				candidate := *payment
				candidate.GatewayOrderNo = fmt.Sprintf("merchant-%d-%d", payment.ID, i)
				reserved, err := repo.PrepareProviderAttempt(&candidate, candidate.GatewayOrderNo)
				return providerAttemptRaceResult{reserved: reserved, err: err}
			})
			winners := 0
			for _, result := range results {
				if result.reserved {
					winners++
				}
			}
			if winners != 1 {
				t.Fatalf("durable provider attempt reservation winners=%d, want 1", winners)
			}
			var current models.Payment
			if err := db.First(&current, payment.ID).Error; err != nil {
				t.Fatal(err)
			}
			if current.OrderID != order.ID || current.Status != constants.PaymentStatusInitiated ||
				current.GatewayOrderNo == "" || current.ProviderRef != current.GatewayOrderNo {
				t.Fatalf("inconsistent reserved attempt: %+v", current)
			}
			var unsettled []models.Payment
			unsettled, err := repo.ListUnsettledAttempts(order.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(unsettled) != 1 || unsettled[0].ID != payment.ID {
				t.Fatalf("unsettled reservation count=%d", len(unsettled))
			}
		})
	}
}

func TestCIPostgresProviderReceiptCannotRegressConcurrentCallback(t *testing.T) {
	for _, n := range []int{8, 16} {
		t.Run(fmt.Sprintf("race-rounds-%d", n), func(t *testing.T) {
			db, svc, order, payment := newPostgresProviderAttemptFixture(t)
			payment.GatewayOrderNo = fmt.Sprintf("merchant-%d", payment.ID)
			payment.ProviderRef = payment.GatewayOrderNo
			if reserved, err := repository.NewPaymentRepository(db).PrepareProviderAttempt(payment, payment.GatewayOrderNo); err != nil || !reserved {
				t.Fatalf("prepare provider attempt reserved=%v err=%v", reserved, err)
			}
			receipt := *payment
			receipt.PayURL = "https://gateway.example.invalid/pay/synthetic"
			receipt.QRCode = "synthetic://qr"
			receipt.Status = constants.PaymentStatusPending
			receipt.ProviderRef = payment.GatewayOrderNo
			input := PaymentCallbackInput{
				PaymentID: payment.ID, ChannelID: payment.ChannelID, OrderNo: order.OrderNo,
				Status: constants.PaymentStatusSuccess, Amount: payment.Amount, Currency: payment.Currency,
				ProviderRef: "provider-receipt-authoritative",
			}
			results := runProviderAttemptRace(t, n, func(i int) providerAttemptRaceResult {
				if i%2 == 0 {
					committed, err := repository.NewPaymentRepository(db).CommitProviderReceipt(&receipt, payment.GatewayOrderNo)
					return providerAttemptRaceResult{committed: committed, err: err}
				}
				stalePayment, staleOrder := *payment, *order
				_, changed, err := svc.applyPaymentUpdate(&stalePayment, &staleOrder, input.Status, input, time.Now())
				return providerAttemptRaceResult{reserved: changed, err: err}
			})
			_ = results
			var current models.Payment
			if err := db.First(&current, payment.ID).Error; err != nil {
				t.Fatal(err)
			}
			var savedOrder models.Order
			if err := db.First(&savedOrder, order.ID).Error; err != nil {
				t.Fatal(err)
			}
			if current.Status != constants.PaymentStatusSuccess || current.ProviderRef != input.ProviderRef {
				t.Fatalf("provider response regressed callback terminal receipt: status=%s provider_ref=%q", current.Status, current.ProviderRef)
			}
			if savedOrder.Status != constants.OrderStatusPaid {
				t.Fatalf("callback did not durably pay order: %s", savedOrder.Status)
			}
		})
	}
}

func TestCIPostgresProviderReceiptPreservesDifferentObservedReference(t *testing.T) {
	db, _, _, payment := newPostgresProviderAttemptFixture(t)
	payment.GatewayOrderNo = fmt.Sprintf("merchant-%d", payment.ID)
	payment.ProviderRef = payment.GatewayOrderNo
	repo := repository.NewPaymentRepository(db)
	if reserved, err := repo.PrepareProviderAttempt(payment, payment.GatewayOrderNo); err != nil || !reserved {
		t.Fatalf("prepare provider attempt reserved=%v err=%v", reserved, err)
	}
	if err := db.Model(&models.Payment{}).Where("id = ?", payment.ID).
		Updates(map[string]interface{}{"status": constants.PaymentStatusPending, "provider_ref": "observed-provider-reference"}).Error; err != nil {
		t.Fatal(err)
	}
	receipt := *payment
	receipt.Status = constants.PaymentStatusPending
	receipt.ProviderRef = payment.GatewayOrderNo
	receipt.PayURL = "https://gateway.example.invalid/pay/receipt"
	if committed, err := repo.CommitProviderReceipt(&receipt, payment.GatewayOrderNo); err != nil || !committed {
		t.Fatalf("commit provider receipt committed=%v err=%v", committed, err)
	}
	var current models.Payment
	if err := db.First(&current, payment.ID).Error; err != nil {
		t.Fatal(err)
	}
	if current.ProviderRef != "observed-provider-reference" || current.PayURL != receipt.PayURL {
		t.Fatalf("receipt commit overwrote observed reference or lost URL: ref=%q url=%q", current.ProviderRef, current.PayURL)
	}
}


func TestCIPostgresReconciliationFenceRejectsNewProviderAttemptReservation(t *testing.T) {
	db, _, _, payment := newPostgresProviderAttemptFixture(t)
	if err := db.Model(&models.Payment{}).Where("id = ?", payment.ID).Update("reconciliation_required", true).Error; err != nil {
		t.Fatal(err)
	}
	candidate := *payment
	candidate.GatewayOrderNo = fmt.Sprintf("must-not-reserve-%d", payment.ID)
	reserved, err := repository.NewPaymentRepository(db).PrepareProviderAttempt(&candidate, candidate.GatewayOrderNo)
	if err != nil {
		t.Fatal(err)
	}
	if reserved {
		t.Fatal("reconciliation-held payment accepted a new provider attempt")
	}
	var current models.Payment
	if err := db.First(&current, payment.ID).Error; err != nil {
		t.Fatal(err)
	}
	if current.GatewayOrderNo != "" || current.ProviderRef != "" || !current.ReconciliationRequired {
		t.Fatalf("reconciliation-held attempt mutated: gateway=%q ref=%q", current.GatewayOrderNo, current.ProviderRef)
	}
}

func TestCIPostgresReconciliationFenceRejectsLateProviderReceiptCommit(t *testing.T) {
	db, _, _, payment := newPostgresProviderAttemptFixture(t)
	gatewayNo := fmt.Sprintf("merchant-held-%d", payment.ID)
	if err := db.Model(&models.Payment{}).Where("id = ?", payment.ID).Updates(map[string]interface{}{
		"status": constants.PaymentStatusPending,
		"gateway_order_no": gatewayNo,
		"provider_ref": "observed-provider-receipt",
		"pay_url": "https://gateway.example.invalid/observed",
		"reconciliation_required": true,
		"reconciliation_reason": "late_provider_success",
	}).Error; err != nil {
		t.Fatal(err)
	}
	delayed := *payment
	delayed.GatewayOrderNo = gatewayNo
	delayed.ProviderRef = gatewayNo
	delayed.PayURL = "https://gateway.example.invalid/stale-create-response"
	delayed.QRCode = "synthetic://stale"
	committed, err := repository.NewPaymentRepository(db).CommitProviderReceipt(&delayed, gatewayNo)
	if err != nil {
		t.Fatal(err)
	}
	if committed {
		t.Fatal("late provider receipt overwrote a reconciliation-held payment")
	}
	var current models.Payment
	if err := db.First(&current, payment.ID).Error; err != nil {
		t.Fatal(err)
	}
	if current.Status != constants.PaymentStatusPending || !current.ReconciliationRequired ||
		current.ReconciliationReason != "late_provider_success" ||
		current.ProviderRef != "observed-provider-receipt" ||
		current.PayURL != "https://gateway.example.invalid/observed" {
		t.Fatalf("reconciliation hold changed after late receipt: %+v", current)
	}
}

func TestCIPostgresReconciliationReservationSurvivesExpiredStatus(t *testing.T) {
	db, _, order, payment := newPostgresProviderAttemptFixture(t)
	if err := db.Model(&models.Payment{}).Where("id = ?", payment.ID).Updates(map[string]interface{}{
		"status": constants.PaymentStatusExpired, "reconciliation_required": true,
		"reconciliation_reason": "late_provider_success",
	}).Error; err != nil {
		t.Fatal(err)
	}
	rows, err := repository.NewPaymentRepository(db).ListUnsettledAttempts(order.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].ID != payment.ID || !rows[0].ReconciliationRequired {
		t.Fatalf("expired reconciliation reservation lost: %+v", rows)
	}
}
