package public

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/provider"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestPublicAffiliateClickSanitizesLegacyHTTPMetadata(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:public_click_%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.User{}, &models.Setting{}, &models.AffiliateProfile{}, &models.AffiliateClick{}); err != nil {
		t.Fatal(err)
	}
	user := models.User{Email: "click-fixture@example.invalid", PasswordHash: "fixture", Status: constants.UserStatusActive}
	if err := db.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	profile := models.AffiliateProfile{UserID: user.ID, AffiliateCode: "CLICKHTTP", Status: constants.AffiliateProfileStatusActive}
	if err := db.Create(&profile).Error; err != nil {
		t.Fatal(err)
	}
	settings := service.NewSettingService(repository.NewSettingRepository(db))
	if _, err := settings.UpdateAffiliateSetting(service.AffiliateSetting{Enabled: true, CommissionRate: 20}); err != nil {
		t.Fatal(err)
	}
	svc := service.NewAffiliateService(repository.NewAffiliateRepository(db), repository.NewUserRepository(db), nil, nil, settings)
	router := gin.New()
	router.POST("/public/affiliate/click", New(&provider.Container{AffiliateService: svc}).TrackAffiliateClick)
	post := func(visitor, path string) {
		raw, _ := json.Marshal(map[string]string{"affiliate_code": profile.AffiliateCode, "visitor_key": visitor, "landing_path": path, "referrer": "https://example.invalid/private?token=fixture-secret"})
		req := httptest.NewRequest(http.MethodPost, "/public/affiliate/click", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", strings.Repeat("x", 1100))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var body struct {
			StatusCode int `json:"status_code"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.StatusCode != 0 {
			t.Fatal("best-effort click rejected valid HTTP request")
		}
	}
	post("legacy-http-fixture", "/orders/fixture-private-id?token=fixture-secret")
	post("legacy-http-fixture", "/orders/another-private-id?token=fixture-secret")
	post(strings.Repeat("x", 129), "/orders/third")
	var rows []models.AffiliateClick
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 {
		t.Fatal("invalid or duplicate HTTP attribution persisted")
	}
	if rows[0].LandingPath != "/orders/:order_no" || rows[0].Referrer != "https://example.invalid" || len(rows[0].UserAgent) != 1024 {
		t.Fatal("HTTP metadata boundary violated")
	}
}
