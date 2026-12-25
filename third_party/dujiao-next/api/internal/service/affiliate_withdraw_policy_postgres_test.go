package service

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/testsupport"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type withdrawPolicyProbeRepo struct {
	repository.AffiliateRepository
	reached, release chan struct{}
	once             *sync.Once
}

func (r *withdrawPolicyProbeRepo) WithTx(tx *gorm.DB) repository.AffiliateRepository {
	return &withdrawPolicyProbeRepo{AffiliateRepository: r.AffiliateRepository.WithTx(tx), reached: r.reached, release: r.release, once: r.once}
}
func (r *withdrawPolicyProbeRepo) ListAvailableCommissionsForUpdate(profileID uint) ([]models.AffiliateCommission, error) {
	r.once.Do(func() { close(r.reached); <-r.release })
	return r.AffiliateRepository.ListAvailableCommissionsForUpdate(profileID)
}

func TestCIPostgresAffiliateWithdrawalPolicyLinearization(t *testing.T) {
	db := testsupport.OpenIsolatedPostgres(t, &models.User{}, &models.Order{}, &models.Setting{}, &models.AffiliateProfile{}, &models.AffiliateWithdrawRequest{}, &models.AffiliateCommission{})
	settings := NewSettingService(repository.NewSettingRepository(db))
	enabled := AffiliateSetting{Enabled: true, CommissionRate: 20, MinWithdrawAmount: 1, WithdrawChannels: []string{"synthetic"}}
	if _, err := settings.UpdateAffiliateSetting(enabled); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewAffiliateRepository(db)
	user := createAffiliateTestUser(t, db, "policy-ci@example.invalid")
	profile := createAffiliateTestProfile(t, db, user.ID, "policy-ci", constants.AffiliateProfileStatusActive)
	order := createTestOrder(t, db, user.ID, "policy-ci-order", decimal.NewFromInt(100))
	row := models.AffiliateCommission{AffiliateProfileID: profile.ID, OrderID: order.ID, CommissionType: constants.AffiliateCommissionTypeOrder, BaseAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(100)), CommissionAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(20)), Status: constants.AffiliateCommissionStatusAvailable}
	if err := repo.CreateCommission(&row); err != nil {
		t.Fatal(err)
	}
	probe := &withdrawPolicyProbeRepo{AffiliateRepository: repo, reached: make(chan struct{}), release: make(chan struct{}), once: &sync.Once{}}
	svc := NewAffiliateService(probe, repository.NewUserRepository(db), repository.NewOrderRepository(db), nil, settings)
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(probe.release) }) }
	defer release()
	input := AffiliateWithdrawApplyInput{RequestID: "7f16f8a3-0c35-4d05-a3fc-bb39418710c2", Amount: decimal.NewFromInt(7), Channel: "synthetic", Account: "fixture"}
	type result struct {
		row *models.AffiliateWithdrawRequest
		err error
	}
	resultCh := make(chan result, 1)
	go func() { r, e := svc.ApplyWithdraw(user.ID, input); resultCh <- result{r, e} }()
	select {
	case <-probe.reached:
	case r := <-resultCh:
		t.Fatalf("reservation failed before lock proof %v", r.err)
	case <-time.After(5 * time.Second):
		t.Fatal("reservation did not reach protected step")
	}
	disabled := enabled
	disabled.Enabled = false
	// The actual withdrawal path is paused after policy check, before taking
	// the available commission rows. A competing administrator write must
	// acquire an incompatible lock, not silently commit another policy.
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL lock_timeout = '300ms'").Error; err != nil {
			return err
		}
		_, err := NewSettingService(repository.NewSettingRepository(tx)).UpdateAffiliateSetting(disabled)
		return err
	})
	var lockErr *pgconn.PgError
	if !errors.As(err, &lockErr) || lockErr.Code != "55P03" {
		t.Errorf("concurrent policy update did not meet protected row lock: %v", err)
	}
	release()
	var first result
	select {
	case first = <-resultCh:
	case <-time.After(5 * time.Second):
		t.Fatal("reservation failed to complete")
	}
	if first.err != nil || first.row == nil {
		t.Fatalf("authorized earlier reservation failed %v", first.err)
	}
	if _, err := settings.UpdateAffiliateSetting(disabled); err != nil {
		t.Fatal("policy update after commit failed")
	}
	replay, err := svc.ApplyWithdraw(user.ID, input)
	if err != nil || replay == nil || replay.ID != first.row.ID || !replay.RequestReplay {
		t.Fatal("disabled policy blocked authoritative receipt")
	}
	input.RequestID = "7f16f8a3-0c35-4d05-a3fc-bb39418710c3"
	if got, err := svc.ApplyWithdraw(user.ID, input); got != nil || !errors.Is(err, ErrAffiliateDisabled) {
		t.Fatal("new reservation ignored committed disable")
	}
	var count int64
	if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("incorrect number of committed withdrawals")
	}
	var commissions []models.AffiliateCommission
	if err := db.Find(&commissions).Error; err != nil {
		t.Fatal(err)
	}
	reserved := decimal.Zero
	for _, r := range commissions {
		if r.WithdrawRequestID != nil {
			reserved = reserved.Add(r.CommissionAmount.Decimal)
		}
	}
	if !reserved.Equal(decimal.NewFromInt(7)) {
		t.Fatal("old policy duplicated reservation")
	}
	t.Log("actual PostgreSQL policy row lock blocked concurrent disable; original receipt preserved, subsequent reservation rejected")
}
