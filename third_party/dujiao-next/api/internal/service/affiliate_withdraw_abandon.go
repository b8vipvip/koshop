package service

import (
	"errors"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	affiliateWithdrawAbandonStatus     = "abandoned_before_submit"
	affiliateWithdrawAbandonDigest     = "withdraw_abandon_fence_v1"
	affiliateWithdrawAbandonDailyLimit = 20
)

var ErrAffiliateWithdrawAbandonLimit = errors.New("affiliate withdraw abandon limit")

// A zero-value, soft-deleted identity fence is never a financial withdrawal.
// Keeping it in the unique keyed table also means the original keyed Apply
// implementation rejects a late replay after rollback to that implementation.
func isAffiliateWithdrawAbandonFence(row *models.AffiliateWithdrawRequest) bool {
	return row != nil && row.ID != 0 && row.AffiliateProfileID != 0 && row.DeletedAt.Valid &&
		row.Status == affiliateWithdrawAbandonStatus && row.RequestDigest == affiliateWithdrawAbandonDigest &&
		row.RequestKey != nil && row.Amount.Decimal.IsZero() &&
		row.Channel == "" && row.Account == "" && row.RejectReason == "" && row.ProcessedBy == nil && row.ProcessedAt == nil
}

func affiliateWithdrawAbandonReceipt(meta *affiliateWithdrawIdentity) *AffiliateWithdrawReceipt {
	return &AffiliateWithdrawReceipt{RequestID: meta.id, Abandoned: true, Status: affiliateWithdrawAbandonStatus}
}

// A malformed historical fence with any bound commission is not proof that
// no money was reserved. Refuse to reopen the client intent on corruption.
func validateAffiliateWithdrawAbandonFence(tx *gorm.DB, rowID uint) error {
	var count int64
	if err := tx.Unscoped().Model(&models.AffiliateCommission{}).Where("withdraw_request_id = ?", rowID).Count(&count).Error; err != nil {
		return err
	}
	if count != 0 {
		return ErrAffiliateWithdrawRequestConflict
	}
	return nil
}

// AbandonPendingAffiliateWithdrawal resolves an uncertain *request identity*,
// not a submitted withdrawal. The same profile row is locked by ApplyWithdraw.
// If submission won the race, return its existing receipt without canceling,
// refunding, rejecting or changing any financial row. If abandon won, retain
// a durable unique fence so a delayed submission cannot reserve commission.
func (s *AffiliateService) AbandonPendingAffiliateWithdrawal(userID uint, requestID string) (*AffiliateWithdrawReceipt, error) {
	if s == nil || s.repo == nil || userID == 0 {
		return nil, ErrAffiliateNotOpened
	}
	meta, err := newAffiliateWithdrawIdentity(userID, requestID, decimal.Zero, "", "")
	if err != nil {
		return nil, err
	}
	if meta == nil {
		return nil, ErrAffiliateWithdrawRequestInvalid
	}
	var receipt *AffiliateWithdrawReceipt
	err = s.repo.Transaction(func(tx *gorm.DB) error {
		var profile models.AffiliateProfile
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ?", userID).Take(&profile).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrAffiliateNotOpened
		}
		if err != nil {
			return err
		}
		var existing models.AffiliateWithdrawRequest
		found := tx.Unscoped().Where("request_key = ?", meta.key).Limit(1).Find(&existing)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected != 0 {
			if existing.ID == 0 || existing.AffiliateProfileID != profile.ID {
				return ErrAffiliateWithdrawRequestConflict
			}
			if isAffiliateWithdrawAbandonFence(&existing) {
				if err := validateAffiliateWithdrawAbandonFence(tx, existing.ID); err != nil {
					return err
				}
				receipt = affiliateWithdrawAbandonReceipt(meta)
				return nil
			}
			if existing.DeletedAt.Valid || !existing.Amount.Decimal.IsPositive() {
				return ErrAffiliateWithdrawRequestConflict
			}
			receipt = &AffiliateWithdrawReceipt{ID: existing.ID, RequestID: meta.id, Status: existing.Status}
			return nil
		}
		now := time.Now()
		// Bound new fences per actor under the same lock. Existing receipt/fence
		// recovery is intentionally before this quota and remains available.
		var count int64
		if err := tx.Unscoped().Model(&models.AffiliateWithdrawRequest{}).
			Where("affiliate_profile_id = ? AND status = ? AND request_digest = ? AND created_at >= ?", profile.ID, affiliateWithdrawAbandonStatus, affiliateWithdrawAbandonDigest, now.Add(-24*time.Hour)).Count(&count).Error; err != nil {
			return err
		}
		if count >= affiliateWithdrawAbandonDailyLimit {
			return ErrAffiliateWithdrawAbandonLimit
		}
		fence := &models.AffiliateWithdrawRequest{
			AffiliateProfileID: profile.ID, RequestKey: &meta.key, RequestDigest: affiliateWithdrawAbandonDigest,
			Amount: models.NewMoneyFromDecimal(decimal.Zero), Status: affiliateWithdrawAbandonStatus,
			CreatedAt: now, UpdatedAt: now, DeletedAt: gorm.DeletedAt{Time: now, Valid: true},
		}
		if err := tx.Create(fence).Error; err != nil {
			return err
		}
		if err := validateAffiliateWithdrawAbandonFence(tx, fence.ID); err != nil {
			return err
		}
		receipt = affiliateWithdrawAbandonReceipt(meta)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return receipt, nil
}
