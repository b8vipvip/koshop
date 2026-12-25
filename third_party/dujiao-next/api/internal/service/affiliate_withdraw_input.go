package service

import (
	"strings"
	"unicode/utf8"

	"github.com/shopspring/decimal"
)

// ParseAffiliateWithdrawalAmount bounds text and the decimal's coefficient
// and scale before arithmetic. The persisted amount remains a two-place
// currency value; ordinary legacy decimal and bounded exponent forms retain
// their existing rounding behavior.
func ParseAffiliateWithdrawalAmount(raw string) (decimal.Decimal, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) == 0 || len(raw) > 64 {
		return decimal.Zero, ErrAffiliateWithdrawAmountInvalid
	}
	value, err := decimal.NewFromString(raw)
	if err != nil {
		return decimal.Zero, ErrAffiliateWithdrawAmountInvalid
	}
	return boundedAffiliateWithdrawalAmount(value)
}

func boundedAffiliateWithdrawalAmount(value decimal.Decimal) (decimal.Decimal, error) {
	if value.Exponent() < -18 || value.Exponent() > 18 || value.Coefficient().BitLen() > 120 {
		return decimal.Zero, ErrAffiliateWithdrawAmountInvalid
	}
	rounded := value.Round(2)
	// DB column is decimal(20,2): never ask the database to truncate/overflow.
	if !rounded.IsPositive() || rounded.GreaterThanOrEqual(decimal.New(1, 18)) {
		return decimal.Zero, ErrAffiliateWithdrawAmountInvalid
	}
	return rounded, nil
}

// ValidateAffiliateWithdrawalPayoutFields mirrors the actual VARCHAR limits
// before hashing, account provisioning or reserving commissions.
func ValidateAffiliateWithdrawalPayoutFields(channel, account string) error {
	channel, account = strings.TrimSpace(channel), strings.TrimSpace(account)
	if channel == "" || account == "" || !utf8.ValidString(channel) || !utf8.ValidString(account) ||
		utf8.RuneCountInString(channel) > 50 || utf8.RuneCountInString(account) > 255 {
		return ErrAffiliateWithdrawChannelInvalid
	}
	return nil
}
