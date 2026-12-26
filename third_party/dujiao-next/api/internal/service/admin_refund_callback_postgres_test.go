package service

import (
	"fmt"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/testsupport"
	"github.com/shopspring/decimal"
)


func TestCIPostgresAdminRefundOutboxCommitIsAtomic(t *testing.T) {
	for _, mode := range []string{"wallet", "manual"} {
		t.Run(mode, func(t *testing.T) {
			db := testsupport.OpenIsolatedPostgres(t,
				&models.User{}, &models.Order{}, &models.OrderItem{}, &models.Fulfillment{},
				&models.WalletAccount{}, &models.WalletTransaction{}, &models.OrderRefundRecord{},
				&models.DownstreamOrderRef{},
			)
			createTestUser(t, db, 861)
			orders := repository.NewOrderRepository(db)
			records := repository.NewOrderRefundRecordRepository(db)
			users := repository.NewUserRepository(db)
			order := createTestOrder(t, db, 861, fmt.Sprintf("ci-refund-outbox-commit-%s", mode), decimal.NewFromInt(100))
			if err := db.Model(order).Updates(map[string]interface{}{
				"paid_at": time.Now(), "status": constants.OrderStatusCompleted,
			}).Error; err != nil {
				t.Fatal(err)
			}
			refs := repository.NewDownstreamOrderRefRepository(db)
			ref := models.DownstreamOrderRef{
				OrderID: order.ID, ApiCredentialID: 1,
				DownstreamOrderNo: order.OrderNo,
				CallbackURL: "https://example.invalid/refund-callback",
				CallbackStatus: constants.CallbackStatusPending,
			}
			if err := refs.Create(&ref); err != nil {
				t.Fatal(err)
			}
			callbacks := NewDownstreamCallbackService(refs, orders, nil, nil)
			amount := models.NewMoneyFromDecimal(decimal.NewFromInt(20))
			requestID := "7f16f8a3-0c35-4d05-a3fc-bb39418710b2"
			if mode == "wallet" {
				wallet := NewWalletService(repository.NewWalletRepository(db), orders, records, users, nil, nil)
				wallet.SetDownstreamCallbackService(callbacks)
				if _, _, _, err := wallet.AdminRefundToWallet(AdminRefundToWalletInput{
					AdminID: 11, RequestID: requestID, OrderID: order.ID, Amount: amount,
					Remark: "synthetic PostgreSQL outbox commit",
				}); err != nil {
					t.Fatal(err)
				}
			} else {
				manual := NewOrderRefundService(orders, users, records, nil, nil)
				manual.SetDownstreamCallbackService(callbacks)
				if _, _, err := manual.AdminManualRefund(AdminManualRefundInput{
					AdminID: 11, RequestID: requestID, OrderID: order.ID, Amount: amount,
					Remark: "synthetic PostgreSQL outbox commit",
				}); err != nil {
					t.Fatal(err)
				}
			}
			var current models.Order
			if err := db.First(&current, order.ID).Error; err != nil {
				t.Fatal(err)
			}
			if current.Status != constants.OrderStatusPartiallyRefunded || current.RefundedAmount.StringFixed(2) != "20.00" {
				t.Fatalf("committed refund missing from order: status=%s refunded=%s", current.Status, current.RefundedAmount.StringFixed(2))
			}
			var refundCount, walletTxnCount, walletAccountCount int64
			if err := db.Model(&models.OrderRefundRecord{}).Count(&refundCount).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&models.WalletTransaction{}).Count(&walletTxnCount).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&models.WalletAccount{}).Count(&walletAccountCount).Error; err != nil {
				t.Fatal(err)
			}
			wantWalletRows := int64(0)
			wantWalletAccounts := int64(0)
			if mode == "wallet" {
				wantWalletRows, wantWalletAccounts = 1, 1
			}
			if refundCount != 1 || walletTxnCount != wantWalletRows || walletAccountCount != wantWalletAccounts {
				t.Fatalf("committed financial rows mismatch: refunds=%d wallet_txns=%d wallet_accounts=%d", refundCount, walletTxnCount, walletAccountCount)
			}
			savedRef, err := refs.GetByID(ref.ID)
			if err != nil || savedRef == nil {
				t.Fatalf("load callback ref: %v", err)
			}
			if savedRef.CallbackRevision != 1 || savedRef.CallbackStatus != constants.CallbackStatusPending || savedRef.CallbackEventKey == "" {
				t.Fatalf("committed outbox event missing: revision=%d status=%s key=%q", savedRef.CallbackRevision, savedRef.CallbackStatus, savedRef.CallbackEventKey)
			}
		})
	}
}

func TestCIPostgresAdminRefundOutboxFailureRollsBackFinancialMutation(t *testing.T) {
	for _, mode := range []string{"wallet", "manual"} {
		t.Run(mode, func(t *testing.T) {
			db := testsupport.OpenIsolatedPostgres(t,
				&models.User{}, &models.Order{}, &models.OrderItem{}, &models.Fulfillment{},
				&models.WalletAccount{}, &models.WalletTransaction{}, &models.OrderRefundRecord{},
				&models.DownstreamOrderRef{},
			)
			createTestUser(t, db, 861)
			orders := repository.NewOrderRepository(db)
			records := repository.NewOrderRefundRecordRepository(db)
			users := repository.NewUserRepository(db)
			order := createTestOrder(t, db, 861, fmt.Sprintf("ci-refund-outbox-%s", mode), decimal.NewFromInt(100))
			if err := db.Model(order).Updates(map[string]interface{}{
				"paid_at": time.Now(), "status": constants.OrderStatusCompleted,
			}).Error; err != nil {
				t.Fatal(err)
			}

			refs := repository.NewDownstreamOrderRefRepository(db)
			ref := models.DownstreamOrderRef{
				OrderID: order.ID, ApiCredentialID: 1,
				DownstreamOrderNo: order.OrderNo,
				CallbackURL: "https://example.invalid/refund-callback",
				CallbackStatus: constants.CallbackStatusPending,
			}
			if err := refs.Create(&ref); err != nil {
				t.Fatal(err)
			}
			callbacks := NewDownstreamCallbackService(refs, orders, nil, nil)

			// PostgreSQL raises from the callback-revision write itself. This
			// proves the refund, wallet credit, receipt and outbox share one DB tx.
			if err := db.Exec(`
				CREATE FUNCTION fail_synthetic_refund_outbox() RETURNS trigger AS $$
				BEGIN
					RAISE EXCEPTION 'synthetic refund outbox failure';
				END;
				$$ LANGUAGE plpgsql
			`).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Exec(`
				CREATE TRIGGER fail_synthetic_refund_outbox
				BEFORE UPDATE OF callback_revision ON downstream_order_refs
				FOR EACH ROW EXECUTE FUNCTION fail_synthetic_refund_outbox()
			`).Error; err != nil {
				t.Fatal(err)
			}

			amount := models.NewMoneyFromDecimal(decimal.NewFromInt(20))
			requestID := "7f16f8a3-0c35-4d05-a3fc-bb39418710b1"
			var refundErr error
			if mode == "wallet" {
				wallet := NewWalletService(repository.NewWalletRepository(db), orders, records, users, nil, nil)
				wallet.SetDownstreamCallbackService(callbacks)
				_, _, _, refundErr = wallet.AdminRefundToWallet(AdminRefundToWalletInput{
					AdminID: 11, RequestID: requestID, OrderID: order.ID, Amount: amount,
					Remark: "synthetic PostgreSQL outbox rollback",
				})
			} else {
				manual := NewOrderRefundService(orders, users, records, nil, nil)
				manual.SetDownstreamCallbackService(callbacks)
				_, _, refundErr = manual.AdminManualRefund(AdminManualRefundInput{
					AdminID: 11, RequestID: requestID, OrderID: order.ID, Amount: amount,
					Remark: "synthetic PostgreSQL outbox rollback",
				})
			}
			if refundErr == nil {
				t.Fatal("refund unexpectedly succeeded despite callback outbox failure")
			}

			var current models.Order
			if err := db.First(&current, order.ID).Error; err != nil {
				t.Fatal(err)
			}
			if current.Status != constants.OrderStatusCompleted || !current.RefundedAmount.Decimal.IsZero() {
				t.Fatalf("order mutation escaped failed transaction: status=%s refunded=%s", current.Status, current.RefundedAmount.StringFixed(2))
			}
			var refundCount, walletTxnCount, walletAccountCount int64
			if err := db.Model(&models.OrderRefundRecord{}).Count(&refundCount).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&models.WalletTransaction{}).Count(&walletTxnCount).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&models.WalletAccount{}).Count(&walletAccountCount).Error; err != nil {
				t.Fatal(err)
			}
			if refundCount != 0 || walletTxnCount != 0 || walletAccountCount != 0 {
				t.Fatalf("partial financial writes escaped rollback: refunds=%d wallet_txns=%d wallet_accounts=%d", refundCount, walletTxnCount, walletAccountCount)
			}
			savedRef, err := refs.GetByID(ref.ID)
			if err != nil || savedRef == nil {
				t.Fatalf("load callback ref: %v", err)
			}
			if savedRef.CallbackRevision != 0 || savedRef.CallbackStatus != constants.CallbackStatusPending {
				t.Fatalf("outbox revision escaped failed transaction: revision=%d status=%s", savedRef.CallbackRevision, savedRef.CallbackStatus)
			}
		})
	}
}
