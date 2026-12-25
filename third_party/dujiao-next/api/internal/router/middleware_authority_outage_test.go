package router

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dujiao-next/internal/authz"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func assertAuthorityMiddlewareResult(t *testing.T, middleware gin.HandlerFunc, token string, wantHTTP, wantBusiness int, wantDispatch bool) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	dispatched := false
	r.GET("/fixture", middleware, func(c *gin.Context) {
		dispatched = true
		c.JSON(http.StatusOK, gin.H{"status_code": 0})
	})
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/fixture", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	r.ServeHTTP(w, req)
	var body struct {
		StatusCode int `json:"status_code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != wantHTTP || body.StatusCode != wantBusiness || dispatched != wantDispatch {
		t.Errorf("HTTP/business/dispatched: got %d/%d/%v want %d/%d/%v", w.Code, body.StatusCode, dispatched, wantHTTP, wantBusiness, wantDispatch)
	}
	if strings.Contains(w.Body.String(), "synthetic-private-db-detail") {
		t.Error("database error detail exposed")
	}
}

func TestJWTAuthorityReadFailureIsNotCredentialRejection(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:authority_outage_%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&models.Admin{}, &models.User{}); err != nil {
		t.Fatal(err)
	}
	admins, users := repository.NewAdminRepository(db), repository.NewUserRepository(db)
	admin := &models.Admin{Username: "synthetic-authority-admin", PasswordHash: "synthetic"}
	now := time.Now()
	user := &models.User{Email: "authority-fixture@example.invalid", PasswordHash: "synthetic", Status: "active", EmailVerifiedAt: &now}
	if err := admins.Create(admin); err != nil {
		t.Fatal(err)
	}
	if err := users.Create(user); err != nil {
		t.Fatal(err)
	}
	dates := jwt.RegisteredClaims{IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}
	adminToken := signToken(t, service.JWTClaims{AdminID: admin.ID, Username: admin.Username, Typ: service.TokenTypAccess, TokenVersion: admin.TokenVersion, RegisteredClaims: dates})
	userToken := signToken(t, service.UserJWTClaims{UserID: user.ID, Email: user.Email, Typ: service.TokenTypAccess, TokenVersion: user.TokenVersion, RegisteredClaims: dates})
	interrupted := false
	if err := db.Callback().Query().Before("gorm:query").Register("fixture:authority-read-outage", func(tx *gorm.DB) {
		if interrupted {
			_ = tx.AddError(errors.New("synthetic-private-db-detail"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	adminMW := JWTAuthMiddleware(middlewareTestSecret, admins)
	userMW := UserJWTAuthMiddleware(middlewareTestSecret, users)
	for _, fixture := range []struct {
		name, token string
		mw          gin.HandlerFunc
	}{
		{"admin", adminToken, adminMW}, {"user", userToken, userMW},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			interrupted = false
			assertAuthorityMiddlewareResult(t, fixture.mw, fixture.token, 200, 0, true)
			interrupted = true
			assertAuthorityMiddlewareResult(t, fixture.mw, fixture.token, 503, 500, false)
			interrupted = false
			assertAuthorityMiddlewareResult(t, fixture.mw, fixture.token, 200, 0, true)
		})
	}
	if err := admins.Delete(admin.ID); err != nil {
		t.Fatal(err)
	}
	if err := users.BatchUpdateStatus([]uint{user.ID}, "disabled"); err != nil {
		t.Fatal(err)
	}
	assertAuthorityMiddlewareResult(t, adminMW, adminToken, 200, 401, false)
	assertAuthorityMiddlewareResult(t, userMW, userToken, 200, 401, false)
}

func TestAdminPolicyAuthorityFailureIsNotCredentialRejection(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:policy_outage_%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	svc, err := authz.NewService(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.GrantRolePolicy("fixture-role", "/fixture", "GET"); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetAdminRoles(7, []string{"fixture-role"}); err != nil {
		t.Fatal(err)
	}
	interrupted := false
	if err := db.Callback().Query().Before("gorm:query").Register("fixture:policy-read-outage", func(tx *gorm.DB) {
		if interrupted {
			_ = tx.AddError(errors.New("synthetic-private-db-detail"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	middleware := func(s *authz.Service) gin.HandlerFunc {
		rb := AdminRBACMiddleware(s)
		return func(c *gin.Context) { c.Set("admin_id", uint(7)); rb(c) }
	}
	assertAuthorityMiddlewareResult(t, middleware(svc), "", 200, 0, true)
	interrupted = true
	assertAuthorityMiddlewareResult(t, middleware(svc), "", 503, 500, false)
	interrupted = false
	assertAuthorityMiddlewareResult(t, middleware(svc), "", 200, 0, true)
	assertAuthorityMiddlewareResult(t, middleware(nil), "", 503, 500, false)
	if err := svc.SetAdminRoles(7, nil); err != nil {
		t.Fatal(err)
	}
	assertAuthorityMiddlewareResult(t, middleware(svc), "", 200, 403, false)
}
