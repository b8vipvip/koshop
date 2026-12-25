package service

import (
	"strings"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
)

func TestAffiliateClickCodeCaseAndNoTruncatedAlias(t *testing.T) {
	svc, db := setupAffiliateServiceTest(t)
	user := createAffiliateTestUser(t, db, "click-code@example.invalid")
	code := strings.Repeat("A", 32)
	profile := createAffiliateTestProfile(t, db, user.ID, code, constants.AffiliateProfileStatusActive)
	if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: strings.ToLower(code), VisitorKey: "case-fixture", LandingPath: "/"}); err != nil {
		t.Fatal(err)
	}
	if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: code + "extra", VisitorKey: "invalid-alias-fixture", LandingPath: "/"}); err != nil {
		t.Fatal(err)
	}
	var rows []models.AffiliateClick
	if err := db.Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].AffiliateProfileID != profile.ID || rows[0].VisitorKey != "case-fixture" {
		t.Fatal("case-insensitive exact code or oversized alias boundary broken")
	}
}
func TestAffiliateAttributionRejectsFutureAndOversizedVisitor(t *testing.T) {
	svc, db := setupAffiliateServiceTest(t)
	a := createAffiliateTestUser(t, db, "time-a@example.invalid")
	b := createAffiliateTestUser(t, db, "time-b@example.invalid")
	first := createAffiliateTestProfile(t, db, a.ID, "TIMEA001", constants.AffiliateProfileStatusActive)
	second := createAffiliateTestProfile(t, db, b.ID, "TIMEB001", constants.AffiliateProfileStatusActive)
	now := time.Now()
	createAffiliateTestClick(t, db, first.ID, "time-fixture", now.Add(-time.Minute))
	createAffiliateTestClick(t, db, second.ID, "time-fixture", now.Add(time.Hour))
	id, _, err := svc.ResolveOrderAffiliateSnapshot(0, second.AffiliateCode, "time-fixture")
	if err != nil || id == nil || *id != first.ID {
		t.Error("future click incorrectly overrode current attribution")
	}
	huge := strings.Repeat("x", 129)
	createAffiliateTestClick(t, db, second.ID, huge, now.Add(-time.Minute))
	id, _, err = svc.ResolveOrderAffiliateSnapshot(0, first.AffiliateCode, huge)
	if err != nil || id == nil || *id != first.ID {
		t.Error("overlong legacy visitor overrode exact code")
	}
	createAffiliateTestClick(t, db, first.ID, "future-dedupe", now.Add(time.Hour))
	if err := svc.TrackClick(AffiliateTrackClickInput{AffiliateCode: first.AffiliateCode, VisitorKey: "future-dedupe", LandingPath: "/"}); err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := db.Model(&models.AffiliateClick{}).Where("visitor_key=?", "future-dedupe").Count(&count).Error; err != nil || count != 2 {
		t.Fatal("future row incorrectly suppressed present click")
	}
}
