package service

import (
	"errors"
	"fmt"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type withdrawPolicyFlipRepo struct {
	repository.AffiliateRepository
	before func() error
}

func (r *withdrawPolicyFlipRepo) Transaction(fn func(tx *gorm.DB) error) error {
	if r.before != nil {
		flip := r.before
		r.before = nil
		if err := flip(); err != nil {
			return err
		}
	}
	return r.AffiliateRepository.Transaction(fn)
}

func TestAffiliateWithdrawalPolicyRecheckedBeforeReservation(t *testing.T) {
	for _, keyed := range []bool{false, true} {
		for _, mode := range []string{"disabled", "minimum", "channel"} {
			t.Run(fmt.Sprintf("keyed-%t-%s", keyed, mode), func(t *testing.T) {
				svc, db := setupAffiliateServiceTest(t)
				if err := db.AutoMigrate(&models.Setting{}, &models.Order{}, &models.AffiliateCommission{}, &models.AffiliateWithdrawRequest{}); err != nil {
					t.Fatal(err)
				}
				settings := NewSettingService(repository.NewSettingRepository(db))
				svc.settingService = settings
				initial := AffiliateSetting{Enabled: true, CommissionRate: 20, MinWithdrawAmount: 1, WithdrawChannels: []string{"synthetic"}}
				if _, err := settings.UpdateAffiliateSetting(initial); err != nil {
					t.Fatal(err)
				}
				user := createAffiliateTestUser(t, db, "policy-fixture@example.invalid")
				profile := createAffiliateTestProfile(t, db, user.ID, "withdraw-policy-fixture", constants.AffiliateProfileStatusActive)
				order := createTestOrder(t, db, user.ID, "withdraw-policy-fixture-order", decimal.NewFromInt(100))
				row := models.AffiliateCommission{AffiliateProfileID: profile.ID, OrderID: order.ID, CommissionType: constants.AffiliateCommissionTypeOrder, BaseAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(100)), CommissionAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(20)), Status: constants.AffiliateCommissionStatusAvailable}
				if err := svc.repo.CreateCommission(&row); err != nil {
					t.Fatal(err)
				}
				next := initial
				var want error
				switch mode {
				case "disabled":
					next.Enabled = false
					want = ErrAffiliateDisabled
				case "minimum":
					next.MinWithdrawAmount = 10
					want = ErrAffiliateWithdrawAmountInvalid
				case "channel":
					next.WithdrawChannels = []string{"replacement"}
					want = ErrAffiliateWithdrawChannelInvalid
				}
				svc.repo = &withdrawPolicyFlipRepo{AffiliateRepository: svc.repo, before: func() error { _, err := settings.UpdateAffiliateSetting(next); return err }}
				input := AffiliateWithdrawApplyInput{Amount: decimal.NewFromInt(7), Channel: "synthetic", Account: "fixture"}
				if keyed {
					input.RequestID = "7f16f8a3-0c35-4d05-a3fc-bb39418710c1"
				}
				if got, err := svc.ApplyWithdraw(user.ID, input); got != nil || !errors.Is(err, want) {
					t.Errorf("obsolete policy allowed reservation: %v", err)
				}
				var count int64
				if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error; err != nil || count != 0 {
					t.Errorf("obsolete policy created %d financial rows", count)
				}
				var rows []models.AffiliateCommission
				if err := db.Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].WithdrawRequestID != nil || !rows[0].CommissionAmount.Decimal.Equal(decimal.NewFromInt(20)) {
					t.Fatal("obsolete policy modified commission ledger")
				}
			})
		}
	}
}

func TestAffiliateWithdrawalPolicyReadFailureDoesNotHideExistingReceipt(t *testing.T) {
	svc, db := setupAffiliateServiceTest(t)
	if err := db.AutoMigrate(&models.Setting{}, &models.Order{}, &models.AffiliateCommission{}, &models.AffiliateWithdrawRequest{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewSettingRepository(db)
	settings := NewSettingService(repo)
	svc.settingService = settings
	if _, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
		t.Fatal(err)
	}
	user := createAffiliateTestUser(t, db, "policy-receipt@example.invalid")
	profile := createAffiliateTestProfile(t, db, user.ID, "policy-receipt", constants.AffiliateProfileStatusActive)
	order := createTestOrder(t, db, user.ID, "policy-receipt-order", decimal.NewFromInt(100))
	if err := svc.repo.CreateCommission(&models.AffiliateCommission{AffiliateProfileID: profile.ID, OrderID: order.ID, CommissionType: constants.AffiliateCommissionTypeOrder, BaseAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(100)), CommissionAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(20)), Status: constants.AffiliateCommissionStatusAvailable}); err != nil {
		t.Fatal(err)
	}
	input := AffiliateWithdrawApplyInput{RequestID: "7f16f8a3-0c35-4d05-a3fc-bb39418710c4", Amount: decimal.NewFromInt(7), Channel: "synthetic", Account: "fixture"}
	first, err := svc.ApplyWithdraw(user.ID, input)
	if err != nil || first == nil {
		t.Fatal("initial reservation failed")
	}
	if _, err := repo.Upsert(constants.SettingKeyAffiliateConfig, models.JSON{"enabled": true, "min_withdraw_amount": "not-a-number"}); err != nil {
		t.Fatal(err)
	}
	replay, err := svc.ApplyWithdraw(user.ID, input)
	if err != nil || replay == nil || replay.ID != first.ID || !replay.RequestReplay {
		t.Fatal("invalid policy hid existing receipt")
	}
	input.RequestID = "7f16f8a3-0c35-4d05-a3fc-bb39418710c5"
	if r, err := svc.ApplyWithdraw(user.ID, input); r != nil || !errors.Is(err, ErrAffiliateConfigInvalid) {
		t.Fatal("invalid authoritative policy admitted a new reservation")
	}
	var count int64
	if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("unexpected financial rows")
	}
}
