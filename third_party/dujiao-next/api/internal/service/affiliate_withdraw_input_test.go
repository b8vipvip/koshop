package service

import (
	"errors"
	"strings"
	"testing"

	"github.com/shopspring/decimal"
)

func TestAffiliateWithdrawalBoundedInput(t *testing.T) {
	for raw, want := range map[string]string{"7": "7.00", " 7.005 ": "7.01", "7e0": "7.00", "999999999999999999.99": "999999999999999999.99"} {
		got, err := ParseAffiliateWithdrawalAmount(raw)
		if err != nil || got.StringFixed(2) != want {
			t.Errorf("ordinary bounded amount %q rejected", raw)
		}
	}
	for _, raw := range []string{"", "0", "-1", "0.004", "1.0000000000000000000", "1e19", "1e-19", "1000000000000000000", "999999999999999999.999", strings.Repeat("1", 65)} {
		if _, err := ParseAffiliateWithdrawalAmount(raw); !errors.Is(err, ErrAffiliateWithdrawAmountInvalid) {
			t.Errorf("invalid bounded amount accepted")
		}
	}
	for _, value := range []decimal.Decimal{decimal.New(1, 19), decimal.New(1, -19), decimal.NewFromInt(0)} {
		if _, err := boundedAffiliateWithdrawalAmount(value); !errors.Is(err, ErrAffiliateWithdrawAmountInvalid) {
			t.Fatal("invalid typed amount accepted")
		}
	}
	if err := ValidateAffiliateWithdrawalPayoutFields(strings.Repeat("甲", 50), strings.Repeat("乙", 255)); err != nil {
		t.Fatal("valid DB character boundaries rejected")
	}
	for _, fields := range [][2]string{{"", "fixture"}, {"fixture", ""}, {"fixture", strings.Repeat("乙", 256)}, {strings.Repeat("甲", 51), "fixture"}} {
		if err := ValidateAffiliateWithdrawalPayoutFields(fields[0], fields[1]); !errors.Is(err, ErrAffiliateWithdrawChannelInvalid) {
			t.Fatal("invalid payout fields accepted")
		}
	}
}
