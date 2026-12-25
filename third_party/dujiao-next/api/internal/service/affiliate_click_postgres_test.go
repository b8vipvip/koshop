package service

import (
	"fmt"
	"sync"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/testsupport"
)

func TestCIPostgresAffiliateClickDedupe(t *testing.T) {
	for _, callers := range []int{8, 16} {
		t.Run(fmt.Sprintf("callers-%d", callers), func(t *testing.T) {
			db := testsupport.OpenIsolatedPostgres(t, &models.User{}, &models.Setting{}, &models.AffiliateProfile{}, &models.AffiliateClick{})
			settings := NewSettingService(repository.NewSettingRepository(db))
			if _, err := settings.UpdateAffiliateSetting(AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
				t.Fatal(err)
			}
			svc := NewAffiliateService(repository.NewAffiliateRepository(db), repository.NewUserRepository(db), nil, nil, settings)
			user := createAffiliateTestUser(t, db, "ci-click@example.invalid")
			profile := createAffiliateTestProfile(t, db, user.ID, "CICLICK1", constants.AffiliateProfileStatusActive)
			ready := sync.WaitGroup{}
			ready.Add(callers)
			start := make(chan struct{})
			done := make(chan error, callers)
			for i := 0; i < callers; i++ {
				go func(i int) {
					ready.Done()
					<-start
					done <- svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: profile.AffiliateCode, VisitorKey: "same-synthetic-visitor", LandingPath: fmt.Sprintf("/products/item%d?fixture=value", i), Referrer: "https://example.invalid/path?fixture=private"})
				}(i)
			}
			ready.Wait()
			close(start)
			for i := 0; i < callers; i++ {
				if err := <-done; err != nil {
					t.Fatalf("click retry failed: %v", err)
				}
			}
			var rows []models.AffiliateClick
			if err := db.Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].LandingPath != "/products/:slug" || rows[0].Referrer != "https://example.invalid" {
				t.Fatal("duplicate or unsanitized click")
			}
			// Different visitor, route kind and promoter remain independent.
			if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: profile.AffiliateCode, VisitorKey: "another-synthetic-visitor", LandingPath: "/products/item"}); err != nil {
				t.Fatal(err)
			}
			if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: profile.AffiliateCode, VisitorKey: "same-synthetic-visitor", LandingPath: "/categories/category"}); err != nil {
				t.Fatal(err)
			}
			other := createAffiliateTestUser(t, db, "other-ci-click@example.invalid")
			promoter := createAffiliateTestProfile(t, db, other.ID, "CICLICK2", constants.AffiliateProfileStatusActive)
			if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: promoter.AffiliateCode, VisitorKey: "same-synthetic-visitor", LandingPath: "/products/item"}); err != nil {
				t.Fatal(err)
			}
			var count int64
			if err := db.Model(&models.AffiliateClick{}).Count(&count).Error; err != nil || count != 4 {
				t.Fatal("separate click scope was silently discarded")
			}
			t.Logf("%d concurrent same-visitor/profile/route-kind clicks: one attribution row, three independent scopes retained", callers)
		})
	}
}
