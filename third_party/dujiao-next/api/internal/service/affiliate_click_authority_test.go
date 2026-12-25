package service

import (
	"strings"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"gorm.io/gorm"
)

type clickAuthorityFlipRepo struct {
	repository.AffiliateRepository
	before func() error
}

func (r *clickAuthorityFlipRepo) flip() error {
	if r.before == nil {
		return nil
	}
	f := r.before
	r.before = nil
	return f()
}
func (r *clickAuthorityFlipRepo) GetProfileByCode(code string) (*models.AffiliateProfile, error) {
	p, err := r.AffiliateRepository.GetProfileByCode(code)
	if err != nil {
		return nil, err
	}
	if err := r.flip(); err != nil {
		return nil, err
	}
	return p, nil
}
func (r *clickAuthorityFlipRepo) Transaction(fn func(*gorm.DB) error) error {
	if err := r.flip(); err != nil {
		return err
	}
	return r.AffiliateRepository.Transaction(fn)
}

func TestAffiliateClickPolicyAndProfileRechecked(t *testing.T) {
	for _, mode := range []string{"policy", "profile"} {
		t.Run(mode, func(t *testing.T) {
			svc, db := setupAffiliateServiceTest(t)
			if err := db.AutoMigrate(&models.Setting{}); err != nil {
				t.Fatal(err)
			}
			settings := NewSettingService(repository.NewSettingRepository(db))
			svc.settingService = settings
			if _, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
				t.Fatal(err)
			}
			user := createAffiliateTestUser(t, db, "click-authority@example.invalid")
			profile := createAffiliateTestProfile(t, db, user.ID, "CLICK001", constants.AffiliateProfileStatusActive)
			svc.repo = &clickAuthorityFlipRepo{AffiliateRepository: svc.repo, before: func() error {
				if mode == "profile" {
					return db.Model(&profile).Update("status", constants.AffiliateProfileStatusDisabled).Error
				}
				_, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: false, CommissionRate: 20})
				return err
			}}
			if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: profile.AffiliateCode, VisitorKey: "synthetic-visitor", LandingPath: "/"}); err != nil {
				t.Fatal(err)
			}
			var count int64
			if err := db.Model(&models.AffiliateClick{}).Count(&count).Error; err != nil || count != 0 {
				t.Fatal("obsolete click authority wrote an attribution row")
			}
		})
	}
}

func TestAffiliateClickMetadataBoundariesAndRouteDedupe(t *testing.T) {
	svc, db := setupAffiliateServiceTest(t)
	user := createAffiliateTestUser(t, db, "click-metadata@example.invalid")
	profile := createAffiliateTestProfile(t, db, user.ID, "CLICK002", constants.AffiliateProfileStatusActive)
	input := AffiliateTrackClickInput{AffiliateCode: profile.AffiliateCode, VisitorKey: "legacy-visitor", LandingPath: "/guest/orders/order-fixture-secret?token=fixture-query-secret#x", Referrer: "https://example.invalid/private?token=fixture-referrer-secret", UserAgent: strings.Repeat("x", 1100)}
	if err := svc.TrackClick(input); err != nil {
		t.Fatal(err)
	}
	input.LandingPath = "/guest/orders/other-order?token=other"
	if err := svc.TrackClick(input); err != nil {
		t.Fatal(err)
	}
	input.VisitorKey = strings.Repeat("x", 129)
	if err := svc.TrackClick(input); err != nil {
		t.Fatal(err)
	}
	var rows []models.AffiliateClick
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Errorf("route-kind dedupe and visitor validation expected 1 row, got %d", len(rows))
	}
	if len(rows) == 0 {
		t.Fatal("valid click not recorded")
	}
	if rows[0].LandingPath != "/guest/orders/:order_no" || rows[0].Referrer != "https://example.invalid" || len(rows[0].UserAgent) > 1024 {
		t.Error("unbounded or private metadata stored")
	}
}
