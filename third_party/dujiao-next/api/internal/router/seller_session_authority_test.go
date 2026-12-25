package router

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/provider"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func TestSellerSessionAuthorityRouteUsesCurrentPrincipal(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:seller_session_authority_%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&models.Admin{}); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewAdminRepository(db)
	admin := &models.Admin{Username: "synthetic-current", PasswordHash: "synthetic", IsSuper: false}
	if err := repo.Create(admin); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	token := signToken(t, service.JWTClaims{AdminID: admin.ID, Username: "old-claim", TokenVersion: admin.TokenVersion, Typ: service.TokenTypAccess, RegisteredClaims: jwt.RegisteredClaims{IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}})
	cfg := &config.Config{}
	cfg.JWT.SecretKey = middlewareTestSecret
	r := SetupRouter(cfg, &provider.Container{Config: cfg, AdminRepo: repo})
	run := func(token string, expected int) map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/session-authority", nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		r.ServeHTTP(w, req)
		var body struct {
			StatusCode int            `json:"status_code"`
			Data       map[string]any `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("unexpected route response %d: %v", w.Code, err)
		}
		if w.Code != 200 || body.StatusCode != expected {
			t.Fatalf("got %d/%d want 200/%d", w.Code, body.StatusCode, expected)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("principal response must not be cached")
		}
		return body.Data
	}
	run("", 401)
	got := run(token, 0)
	if len(got) != 2 || got["username"] != admin.Username || got["admin_id"] != strconv.FormatUint(uint64(admin.ID), 10) {
		t.Fatalf("unexpected account authority response: %v", got)
	}
	admin.Username = "synthetic-renamed"
	if err := repo.Update(admin); err != nil {
		t.Fatal(err)
	}
	if got := run(token, 0); got["username"] != admin.Username {
		t.Fatal("stale claim used instead of current identity")
	}
	if err := repo.Delete(admin.ID); err != nil {
		t.Fatal(err)
	}
	run(token, 401)
}
