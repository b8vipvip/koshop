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

func TestCIPostgresAdminRefundCallbackRevisionIsIdempotentUnderReplay(t *testing.T) {
	for _, callers := range []int{8, 16} {
		t.Run(fmt.Sprintf("callers-%d", callers), func(t *testing.T) {
			db := testsupport.OpenIsolatedPostgres(t,
				&models.User{}, &models.Order{}, &models.OrderItem{}, &models.Fulfillment{},
				&models.WalletAccount{}, &models.WalletTransaction{}, &models.OrderRefundRecord{},
				&models.DownstreamOrderRef{},
			)
			createTestUser(t, db, 861)
			orders := repository.NewOrderRepository(db)
			refs := repository.NewDownstreamOrderRefRepository(db)
			records := repository.NewOrderRefundRecordRepository(db)
			users := repository.NewUserRepository(db)
			wallet := NewWalletService(repository.NewWalletRepository(db), orders, records, users, nil, nil)
			callbacks := NewDownstreamCallbackService(refs, orders, nil, nil)
			wallet.SetDownstreamCallbackService(callbacks)

			order := createTestOrder(t, db, 861, "ci-refund-callback-replay", decimal.NewFromInt(100))
			if err := db.Model(order).Updates(map[string]interface{}{
				"paid_at": time.Now(), "status": constants.OrderStatusCompleted,
			}).Error; err != nil {
				t.Fatal(err)
			}
			ref := &models.DownstreamOrderRef{
				OrderID: order.ID, ApiCredentialID: 1,
				DownstreamOrderNo: order.OrderNo,
				CallbackURL: "https://example.invalid/refund-callback",
				CallbackStatus: constants.CallbackStatusPending,
			}
			if err := refs.Create(ref); err != nil {
				t.Fatal(err)
			}

			input := AdminRefundToWalletInput{
				AdminID: 11, RequestID: "7f16f8a3-0c35-4d05-a3fc-bb39418710c1",
				OrderID: order.ID, Amount: models.NewMoneyFromDecimal(decimal.NewFromInt(20)),
				Remark: "synthetic concurrent callback replay",
			}
			type outcome struct {
				recordID uint
				txnID uint
				replayed bool
				err error
			}
			start := make(chan struct{})
			done := make(chan outcome, callers)
			var ready sync.WaitGroup
			ready.Add(callers)
			for i := 0; i < callers; i++ {
				go func() {
					ready.Done()
					<-start
					_, txn, record, err := wallet.AdminRefundToWallet(input)
					result := outcome{err: err}
					if txn != nil { result.txnID = txn.ID }
					if record != nil { result.recordID, result.replayed = record.ID, record.RequestReplay }
					done <- result
				}()
			}
			ready.Wait()
			close(start)
			var recordID, txnID uint
			fresh := 0
			for i := 0; i < callers; i++ {
				result := <-done
				if result.err != nil || result.recordID == 0 || result.txnID == 0 {
					t.Fatalf("concurrent refund replay failed: %#v", result)
				}
				if recordID == 0 { recordID, txnID = result.recordID, result.txnID }
				if result.recordID != recordID || result.txnID != txnID {
					t.Fatal("same request returned different committed receipt or wallet transaction")
				}
				if !result.replayed { fresh++ }
			}
			if fresh != 1 { t.Fatalf("expected one fresh refund, got %d", fresh) }

			saved, err := refs.GetByID(ref.ID)
			if err != nil || saved == nil { t.Fatalf("load callback reference: %v", err) }
			if saved.CallbackRevision != 1 || saved.CallbackEventKey == "" || saved.CallbackNextAt == nil {
				t.Fatalf("same-request replay advanced or lost durable callback event: revision=%d key=%q next=%v", saved.CallbackRevision, saved.CallbackEventKey, saved.CallbackNextAt)
			}

			// A genuinely new refund request changes the order state again and
			// must stage exactly one new callback generation.
			input.RequestID = "7f16f8a3-0c35-4d05-a3fc-bb39418710c2"
			input.Amount = models.NewMoneyFromDecimal(decimal.NewFromInt(80))
			if _, _, _, err := wallet.AdminRefundToWallet(input); err != nil { t.Fatal(err) }
			saved, err = refs.GetByID(ref.ID)
			if err != nil || saved == nil { t.Fatalf("reload callback reference: %v", err) }
			if saved.CallbackRevision != 2 || saved.CallbackEventKey == "" {
				t.Fatalf("new refund did not stage exactly one next callback generation: revision=%d key=%q", saved.CallbackRevision, saved.CallbackEventKey)
			}

			var current models.Order
			if err := db.First(&current, order.ID).Error; err != nil { t.Fatal(err) }
			if current.RefundedAmount.StringFixed(2) != "100.00" || current.Status != constants.OrderStatusRefunded {
				t.Fatalf("unexpected cumulative refund: status=%s amount=%s", current.Status, current.RefundedAmount.StringFixed(2))
			}
			var refundCount, walletTxnCount int64
			if err := db.Model(&models.OrderRefundRecord{}).Count(&refundCount).Error; err != nil { t.Fatal(err) }
			if err := db.Model(&models.WalletTransaction{}).Count(&walletTxnCount).Error; err != nil { t.Fatal(err) }
			if refundCount != 2 || walletTxnCount != 2 {
				t.Fatalf("expected two committed refunds after one new request: records=%d wallet_transactions=%d", refundCount, walletTxnCount)
			}
		})
	}
}
