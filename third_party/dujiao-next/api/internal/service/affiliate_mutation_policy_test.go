package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type affiliateOpenPolicyFlipRepo struct {
	repository.AffiliateRepository
	before func() error
}

func (r *affiliateOpenPolicyFlipRepo) Transaction(fn func(*gorm.DB) error) error {
	if r.before != nil {
		f := r.before
		r.before = nil
		if e := f(); e != nil {
			return e
		}
	}
	return r.AffiliateRepository.Transaction(fn)
}

type affiliatePaidPolicyFlipRepo struct {
	repository.OrderRepository
	before func() error
}

func (r *affiliatePaidPolicyFlipRepo) Transaction(fn func(*gorm.DB) error) error {
	if r.before != nil {
		f := r.before
		r.before = nil
		if e := f(); e != nil {
			return e
		}
	}
	return r.OrderRepository.Transaction(fn)
}

func TestAffiliateOpeningRechecksPolicyBeforeCreate(t *testing.T) {
	for _, mode := range []string{"disabled", "invalid"} {
		t.Run(mode, func(t *testing.T) {
			svc, db := setupAffiliateServiceTest(t)
			if err := db.AutoMigrate(&models.Setting{}); err != nil {
				t.Fatal(err)
			}
			settingRepo := repository.NewSettingRepository(db)
			settings := NewSettingService(settingRepo)
			svc.settingService = settings
			if _, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
				t.Fatal(err)
			}
			user := createAffiliateTestUser(t, db, "open-policy@example.invalid")
			var expected error
			svc.repo = &affiliateOpenPolicyFlipRepo{AffiliateRepository: svc.repo, before: func() error {
				if mode == "invalid" {
					expected = ErrAffiliateConfigInvalid
					_, err := settingRepo.Upsert(constants.SettingKeyAffiliateConfig, models.JSON{"enabled": true, "min_withdraw_amount": "invalid"})
					return err
				}
				expected = ErrAffiliateDisabled
				_, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: false, CommissionRate: 20})
				return err
			}}
			got, err := svc.OpenAffiliate(user.ID)
			if got != nil || !errors.Is(err, expected) {
				t.Errorf("obsolete opening authority committed: %v", err)
			}
			var count int64
			if err := db.Model(&models.AffiliateProfile{}).Count(&count).Error; err != nil || count != 0 {
				t.Fatal("obsolete open created profile")
			}
		})
	}
}

func TestAffiliatePaidHookRechecksPolicyBeforeMint(t *testing.T) {
	for _, mode := range []string{"disabled", "lower-rate"} {
		t.Run(mode, func(t *testing.T) {
			_, db := setupWalletServiceTest(t)
			createTestUser(t, db, 861)
			if err := db.AutoMigrate(&models.Setting{}, &models.Product{}, &models.ProductSKU{}); err != nil {
				t.Fatal(err)
			}
			settings := NewSettingService(repository.NewSettingRepository(db))
			if _, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
				t.Fatal(err)
			}
			promoter := createAffiliateTestUser(t, db, "paid-policy@example.invalid")
			profile := createAffiliateTestProfile(t, db, promoter.ID, "paid-policy", constants.AffiliateProfileStatusActive)
			root := createTestOrder(t, db, 861, "paid-policy-order", decimal.NewFromInt(100))
			now := time.Now()
			if err := db.Model(root).Updates(map[string]interface{}{"status": constants.OrderStatusCompleted, "paid_at": now, "affiliate_profile_id": profile.ID, "affiliate_code": profile.AffiliateCode}).Error; err != nil {
				t.Fatal(err)
			}
			product := models.Product{Slug: "paid-policy-product", TitleJSON: models.JSON{"zh-CN": "fixture"}, PriceAmount: models.NewMoneyFromDecimal(decimal.NewFromInt(100)), IsAffiliateEnabled: true, IsActive: true}
			if err := db.Create(&product).Error; err != nil {
				t.Fatal(err)
			}
			item := models.OrderItem{OrderID: root.ID, ProductID: product.ID, TitleJSON: models.JSON{"zh-CN": "fixture"}, Quantity: 1, TotalPrice: root.TotalAmount, FulfillmentType: constants.FulfillmentTypeManual}
			if err := db.Create(&item).Error; err != nil {
				t.Fatal(err)
			}
			next := AffiliateSetting{Enabled: mode != "disabled", CommissionRate: 10}
			orders := &affiliatePaidPolicyFlipRepo{OrderRepository: repository.NewOrderRepository(db), before: func() error { _, err := settings.UpdateAffiliateSetting(next); return err }}
			svc := NewAffiliateService(repository.NewAffiliateRepository(db), repository.NewUserRepository(db), orders, repository.NewProductRepository(db), settings)
			if err := svc.HandleOrderPaid(root.ID); err != nil {
				t.Fatal(err)
			}
			var rows []models.AffiliateCommission
			if err := db.Find(&rows).Error; err != nil {
				t.Fatal(err)
			}
			if mode == "disabled" {
				if len(rows) != 0 {
					t.Fatal("obsolete enabled policy minted commission")
				}
			} else if len(rows) != 1 || !rows[0].CommissionAmount.Decimal.Equal(decimal.NewFromInt(10)) {
				t.Fatal("obsolete rate minted wrong commission")
			}
		})
	}
}
