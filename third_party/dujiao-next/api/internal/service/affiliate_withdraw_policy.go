package service

import (
	"github.com/dujiao-next/internal/constants"
	"gorm.io/gorm"
)

// getAffiliateSettingForReservation binds policy to the same transaction as
// a new commission reservation. A policy update and a withdrawal have one
// serialization order; a stale pre-transaction snapshot cannot authorize it.
func (s *SettingService) getAffiliateSettingForReservation(tx *gorm.DB) (AffiliateSetting, error) {
	fallback := AffiliateDefaultSetting()
	if s == nil {
		return fallback, nil
	}
	if s.repo == nil || tx == nil {
		return fallback, ErrAffiliateConfigInvalid
	}
	row, err := s.repo.GetByKeyForShare(tx, constants.SettingKeyAffiliateConfig)
	if err != nil {
		return fallback, err
	}
	if row == nil {
		return fallback, nil
	}
	if err := validateAffiliateFinancialSettingJSON(row.ValueJSON); err != nil {
		return fallback, err
	}
	result := affiliateSettingFromJSON(row.ValueJSON, fallback)
	if err := validateAffiliateFinancialNumbers(result.CommissionRate, result.MinWithdrawAmount); err != nil {
		return fallback, err
	}
	return result, nil
}
