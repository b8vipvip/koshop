package service

import (
	"errors"
	"math"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
)

func TestAffiliateSettingRejectsUnsafeFinancialNumbers(t *testing.T) {
	for _, v := range []interface{}{"NaN", "1e308", "not-a-number", float64(1e18)} {
		repo := newMockSettingRepo()
		repo.store[constants.SettingKeyAffiliateConfig] = models.JSON{"enabled": true, "min_withdraw_amount": v}
		svc := NewSettingService(repo)
		if got, err := svc.GetAffiliateSetting(); !errors.Is(err, ErrAffiliateConfigInvalid) || got.Enabled {
			t.Errorf("historic invalid minimum enabled unsafe policy: %T", v)
		}
		if _, err := svc.Update(constants.SettingKeyAffiliateConfig, map[string]interface{}{"enabled": true, "min_withdraw_amount": v}); !errors.Is(err, ErrAffiliateConfigInvalid) {
			t.Errorf("generic setting accepted invalid minimum: %T", v)
		}
	}
	for _, setting := range []AffiliateSetting{{Enabled: true, CommissionRate: math.NaN()}, {Enabled: true, MinWithdrawAmount: math.Inf(1)}, {Enabled: true, MinWithdrawAmount: 1e18}} {
		repo := newMockSettingRepo()
		svc := NewSettingService(repo)
		if _, err := svc.UpdateAffiliateSetting(setting); !errors.Is(err, ErrAffiliateConfigInvalid) {
			t.Error("typed invalid affiliate policy accepted")
		}
		if _, ok := repo.store[constants.SettingKeyAffiliateConfig]; ok {
			t.Error("invalid financial policy persisted")
		}
	}
}
