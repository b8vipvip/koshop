package service

import (
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/testsupport"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

func seedAffiliateAbandonFixture(t *testing.T, db *gorm.DB, svc *AffiliateService) (models.User, models.AffiliateProfile) {
	t.Helper()
	user := createAffiliateTestUser(t, db, "abandon-fixture@example.invalid")
	profile := createAffiliateTestProfile(t, db, user.ID, "withdraw-abandon-fixture", constants.AffiliateProfileStatusActive)
	order := createTestOrder(t, db, user.ID, "withdraw-abandon-fixture-order", decimal.NewFromInt(100))
	row := models.AffiliateCommission{AffiliateProfileID: profile.ID, OrderID: order.ID, CommissionType: constants.AffiliateCommissionTypeOrder, BaseAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(100)), CommissionAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(20)), Status: constants.AffiliateCommissionStatusAvailable}
	if err := svc.repo.CreateCommission(&row); err != nil {
		t.Fatal(err)
	}
	return user, profile
}

func TestAffiliateWithdrawalAbandonFenceAndReceipt(t *testing.T) {
	svc, db := setupAffiliateServiceTest(t)
	if err := db.AutoMigrate(&models.Order{}, &models.AffiliateCommission{}, &models.AffiliateWithdrawRequest{}); err != nil {
		t.Fatal(err)
	}
	user, profile := seedAffiliateAbandonFixture(t, db, svc)
	input := AffiliateWithdrawApplyInput{RequestID: "7f16f8a3-0c35-4d05-a3fc-bb39418710b5", Amount: decimal.NewFromInt(7), Channel: "synthetic", Account: "fixture"}
	failed, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, "invalid")
	if failed != nil || !errors.Is(err, ErrAffiliateWithdrawRequestInvalid) {
		t.Fatal("invalid key accepted")
	}
	fence, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID)
	if err != nil || fence == nil || !fence.Abandoned || fence.ID != 0 || fence.RequestID != input.RequestID {
		t.Fatalf("wrong fence: %#v %v", fence, err)
	}
	stored, err := svc.GetAffiliateWithdrawReceipt(user.ID, input.RequestID)
	if err != nil || stored == nil || !stored.Abandoned || stored.ID != 0 {
		t.Fatal("durable fence not recoverable")
	}
	// Unexpected financial metadata makes the fence malformed; it must not
	// be reported as an empty receipt or accepted as a safe abandon result.
	fenceFilter := db.Unscoped().Model(&models.AffiliateWithdrawRequest{}).Where("affiliate_profile_id = ? AND status = ?", profile.ID, affiliateWithdrawAbandonStatus)
	if err := fenceFilter.Update("reject_reason", "corrupt-fixture").Error; err != nil {
		t.Fatal(err)
	}
	if r, e := svc.GetAffiliateWithdrawReceipt(user.ID, input.RequestID); r != nil || !errors.Is(e, ErrAffiliateWithdrawRequestConflict) {
		t.Fatal("malformed fence was reported as an empty receipt")
	}
	if r, e := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID); r != nil || !errors.Is(e, ErrAffiliateWithdrawRequestConflict) {
		t.Fatal("malformed fence was accepted as safe")
	}
	if err := db.Unscoped().Model(&models.AffiliateWithdrawRequest{}).Where("affiliate_profile_id = ? AND status = ?", profile.ID, affiliateWithdrawAbandonStatus).Update("reject_reason", "").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplyWithdraw(user.ID, input); !errors.Is(err, ErrAffiliateWithdrawRequestConflict) {
		t.Fatalf("late same identity not fenced: %v", err)
	}
	var all, visible int64
	if err := db.Unscoped().Model(&models.AffiliateWithdrawRequest{}).Count(&all).Error; err != nil || all != 1 {
		t.Fatal("unique fence missing")
	}
	if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&visible).Error; err != nil || visible != 0 {
		t.Fatal("nonfinancial fence visible as a withdrawal")
	}
	rows, total, err := svc.ListUserWithdraws(user.ID, 1, 20, "")
	if err != nil || total != 0 || len(rows) != 0 {
		t.Fatal("fence leaked into user financial list")
	}
	adminRows, adminTotal, err := svc.ListAdminWithdraws(AffiliateAdminWithdrawListFilter{Page: 1, PageSize: 20})
	if err != nil || adminTotal != 0 || len(adminRows) != 0 {
		t.Fatal("fence leaked into admin financial list")
	}
	var fenceRow models.AffiliateWithdrawRequest
	if err := db.Unscoped().First(&fenceRow).Error; err != nil || !isAffiliateWithdrawAbandonFence(&fenceRow) {
		t.Fatal("wrong raw fence")
	}
	if _, err := svc.ReviewWithdraw(1, fenceRow.ID, constants.AffiliateWithdrawActionPay, ""); err == nil {
		t.Fatal("fence accepted by payment review")
	}
	var commissions []models.AffiliateCommission
	if err := db.Find(&commissions).Error; err != nil || len(commissions) != 1 || commissions[0].WithdrawRequestID != nil || !commissions[0].CommissionAmount.Decimal.Equal(decimal.NewFromInt(20)) {
		t.Fatal("abandon modified financial ledger")
	}
	// Corrupt binding to a nonfinancial fence must not be a valid
	// re-open proof, even though the unique key is still fenced.
	if err := db.Model(&models.AffiliateCommission{}).Where("id=?", commissions[0].ID).Update("withdraw_request_id", fenceRow.ID).Error; err != nil {
		t.Fatal(err)
	}
	if r, e := svc.GetAffiliateWithdrawReceipt(user.ID, input.RequestID); r != nil || !errors.Is(e, ErrAffiliateWithdrawRequestConflict) {
		t.Fatal("corrupt fence was returned as safe")
	}
	if r, e := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID); r != nil || !errors.Is(e, ErrAffiliateWithdrawRequestConflict) {
		t.Fatal("corrupt fence was accepted")
	}
	if err := db.Model(&models.AffiliateCommission{}).Where("id=?", commissions[0].ID).Update("withdraw_request_id", nil).Error; err != nil {
		t.Fatal(err)
	}
	// No new identity is exposed to a different account.
	other := createAffiliateTestUser(t, db, "other-abandon@example.invalid")
	createAffiliateTestProfile(t, db, other.ID, "other-abandon", constants.AffiliateProfileStatusActive)
	if receipt, err := svc.GetAffiliateWithdrawReceipt(other.ID, input.RequestID); err != nil || receipt != nil {
		t.Fatal("cross-account receipt leaked")
	}
	// A deliberate new ID can submit. Resolving that ID only returns the
	// accepted real receipt; the original reservation is never canceled.
	input.RequestID = "7f16f8a3-0c35-4d05-a3fc-bb39418710b6"
	first, err := svc.ApplyWithdraw(user.ID, input)
	if err != nil || first == nil {
		t.Fatalf("new intent failed %v", err)
	}
	meta, err := newAffiliateWithdrawIdentity(user.ID, input.RequestID, input.Amount, input.Channel, input.Account)
	if err != nil || meta == nil {
		t.Fatal("could not derive fixture receipt digest")
	}
	if err := db.Model(&models.AffiliateWithdrawRequest{}).Where("id = ?", first.ID).Update("request_digest", "corrupt-fixture").Error; err != nil {
		t.Fatal(err)
	}
	if r, e := svc.GetAffiliateWithdrawReceipt(user.ID, input.RequestID); r != nil || !errors.Is(e, ErrAffiliateWithdrawRequestConflict) {
		t.Fatal("receipt lookup accepted a mismatched payload digest")
	}
	if err := db.Model(&models.AffiliateWithdrawRequest{}).Where("id = ?", first.ID).Update("request_digest", meta.digest).Error; err != nil {
		t.Fatal(err)
	}
	receipt, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID)
	if err != nil || receipt == nil || receipt.Abandoned || receipt.ID != first.ID {
		t.Fatal("accepted withdrawal was not preserved")
	}
	if err := db.Where("affiliate_profile_id=? AND withdraw_request_id=?", profile.ID, first.ID).Find(&commissions).Error; err != nil || len(commissions) != 1 || !commissions[0].CommissionAmount.Decimal.Equal(decimal.NewFromInt(7)) {
		t.Fatal("accepted reservation changed")
	}
	for i := 1; i < affiliateWithdrawAbandonDailyLimit; i++ {
		id := fmt.Sprintf("7f16f8a3-0c35-4d05-a3fc-%012x", i)
		if result, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, id); err != nil || result == nil || !result.Abandoned {
			t.Fatal("valid per-user fence failed")
		}
	}
	if _, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, "7f16f8a3-0c35-4d05-a3fc-1234567890ab"); !errors.Is(err, ErrAffiliateWithdrawAbandonLimit) {
		t.Fatal("new fence limit not enforced")
	}
	if result, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID); err != nil || result == nil || result.ID != first.ID {
		t.Fatal("quota blocked existing receipt recovery")
	}
}

func TestAffiliateWithdrawalAbandonInsertRollback(t *testing.T) {
	svc, db := setupAffiliateServiceTest(t)
	if err := db.AutoMigrate(&models.Order{}, &models.AffiliateCommission{}, &models.AffiliateWithdrawRequest{}); err != nil {
		t.Fatal(err)
	}
	user, _ := seedAffiliateAbandonFixture(t, db, svc)
	id := "7f16f8a3-0c35-4d05-a3fc-bb39418710b7"
	if err := db.Exec("CREATE TRIGGER fail_abandon BEFORE INSERT ON affiliate_withdraw_requests BEGIN SELECT RAISE(ABORT,'synthetic fence failure'); END").Error; err != nil {
		t.Fatal(err)
	}
	if result, err := svc.AbandonPendingAffiliateWithdrawal(user.ID, id); err == nil || result != nil {
		t.Fatal("failed durable fence returned confirmation")
	}
	if err := db.Exec("DROP TRIGGER fail_abandon").Error; err != nil {
		t.Fatal(err)
	}
	if receipt, err := svc.GetAffiliateWithdrawReceipt(user.ID, id); err != nil || receipt != nil {
		t.Fatal("failed fence survived rollback")
	}
	if row, err := svc.ApplyWithdraw(user.ID, AffiliateWithdrawApplyInput{RequestID: id, Amount: decimal.NewFromInt(7), Channel: "synthetic", Account: "fixture"}); err != nil || row == nil {
		t.Fatal("failed fence blocked valid same identity")
	}
}

func TestCIPostgresAffiliateWithdrawAbandonRace(t *testing.T) {
	for _, callers := range []int{8, 16} {
		for _, mode := range []string{"race", "abandon-first", "submit-first"} {
			t.Run(fmt.Sprintf("%s-callers-%d", mode, callers), func(t *testing.T) {
				db := testsupport.OpenIsolatedPostgres(t, &models.User{}, &models.Order{}, &models.AffiliateProfile{}, &models.AffiliateWithdrawRequest{}, &models.AffiliateCommission{})
				settings := NewSettingService(newMockSettingRepo())
				if _, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
					t.Fatal(err)
				}
				svc := NewAffiliateService(repository.NewAffiliateRepository(db), repository.NewUserRepository(db), repository.NewOrderRepository(db), nil, settings)
				user, _ := seedAffiliateAbandonFixture(t, db, svc)
				input := AffiliateWithdrawApplyInput{RequestID: "7f16f8a3-0c35-4d05-a3fc-bb39418710b8", Amount: decimal.NewFromInt(7), Channel: "synthetic", Account: "fixture"}
				if mode == "abandon-first" {
					if r, e := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID); e != nil || r == nil || !r.Abandoned {
						t.Fatal("initial durable fence failed")
					}
				}
				if mode == "submit-first" {
					if r, e := svc.ApplyWithdraw(user.ID, input); e != nil || r == nil {
						t.Fatal("initial reservation failed")
					}
				}
				type result struct {
					abandon bool
					receipt *AffiliateWithdrawReceipt
					row     *models.AffiliateWithdrawRequest
					err     error
				}
				ready := sync.WaitGroup{}
				ready.Add(callers)
				start := make(chan struct{})
				done := make(chan result, callers)
				for i := 0; i < callers; i++ {
					go func(i int) {
						ready.Done()
						<-start
						if i%2 == 0 {
							r, e := svc.AbandonPendingAffiliateWithdrawal(user.ID, input.RequestID)
							done <- result{abandon: true, receipt: r, err: e}
						} else {
							r, e := svc.ApplyWithdraw(user.ID, input)
							done <- result{row: r, err: e}
						}
					}(i)
				}
				ready.Wait()
				close(start)
				received := make([]result, 0, callers)
				for i := 0; i < callers; i++ {
					received = append(received, <-done)
				}
				receipt, err := svc.GetAffiliateWithdrawReceipt(user.ID, input.RequestID)
				if err != nil || receipt == nil {
					t.Fatalf("terminal result missing %v", err)
				}
				if (mode == "abandon-first" && !receipt.Abandoned) || (mode == "submit-first" && receipt.Abandoned) {
					t.Fatal("authoritative result changed after concurrent retries")
				}
				for _, r := range received {
					if r.abandon {
						if r.err != nil || r.receipt == nil || r.receipt.Abandoned != receipt.Abandoned || r.receipt.ID != receipt.ID {
							t.Fatal("abandon returned contradictory result")
						}
					} else if receipt.Abandoned {
						if !errors.Is(r.err, ErrAffiliateWithdrawRequestConflict) || r.row != nil {
							t.Fatal("submission escaped fence")
						}
					} else if r.err != nil || r.row == nil || r.row.ID != receipt.ID {
						t.Fatal("submission did not replay same receipt")
					}
				}
				var all, visible int64
				if err := db.Unscoped().Model(&models.AffiliateWithdrawRequest{}).Count(&all).Error; err != nil || all != 1 {
					t.Fatal("more than one authoritative outcome")
				}
				if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&visible).Error; err != nil {
					t.Fatal(err)
				}
				var rows []models.AffiliateCommission
				if err := db.Find(&rows).Error; err != nil {
					t.Fatal(err)
				}
				base, reserved, available := decimal.Zero, decimal.Zero, decimal.Zero
				for _, r := range rows {
					base = base.Add(r.BaseAmount.Decimal)
					if r.WithdrawRequestID != nil {
						reserved = reserved.Add(r.CommissionAmount.Decimal)
					} else {
						available = available.Add(r.CommissionAmount.Decimal)
					}
				}
				want := decimal.NewFromInt(7)
				if receipt.Abandoned {
					want = decimal.Zero
				}
				if !reserved.Equal(want) || !available.Equal(decimal.NewFromInt(20).Sub(want)) || !base.Equal(decimal.NewFromInt(100)) || ((visible == 0) != receipt.Abandoned) {
					t.Fatal("wrong final financial ledger")
				}
				t.Logf("%s: %d concurrent submit/abandon, one authoritative outcome, abandoned=%v, reserved=%s, available=%s", mode, callers, receipt.Abandoned, reserved.String(), available.String())
			})
		}
	}
}
