package service

import (
	"github.com/dujiao-next/internal/constants"
	"gorm.io/gorm"
)

// getAffiliateSettingForMutation binds policy to the same transaction as
// a new affiliate mutation. Acquire it only after the actor/profile lock so
// the configuration update and financial operation have a serialization order.
func (s *SettingService) getAffiliateSettingForMutation(tx *gorm.DB) (AffiliateSetting, error) {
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
