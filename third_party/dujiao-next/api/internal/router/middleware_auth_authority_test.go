package router

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/dujiao-next/internal/cache"
	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/service"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

// Use only the dedicated ephemeral Redis service supplied by CI. Seeding a
// deliberately obsolete synthetic snapshot models a failed invalidation or
// a delayed old cache write; protected requests must consult current DB data.
func setupObsoleteAuthSnapshotTest(t *testing.T) {
	t.Helper()
	addr := os.Getenv("KOSHOP_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("dedicated test Redis unavailable")
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatal(err)
	}
	if err := cache.InitRedis(&config.RedisConfig{
		Enabled: true, Host: host, Port: port, Prefix: fmt.Sprintf("koshop-test-auth-%d", time.Now().UnixNano()),
	}); err != nil {
		t.Fatal(err)
	}
	client := cache.Client()
	t.Cleanup(func() {
		_ = client.Close()
		_ = cache.InitRedis(nil)
	})
	if err := client.Ping(context.Background()).Err(); err != nil {
		t.Fatal(err)
	}
}

func TestUserJWTMiddlewareRejectsObsoleteActiveCacheAfterDisable(t *testing.T) {
	setupObsoleteAuthSnapshotTest(t)
	repo, user := setupUserMiddlewareTestRepo(t)
	now := time.Now()
	signed := signToken(t, service.UserJWTClaims{
		UserID: user.ID, Email: user.Email, TokenVersion: user.TokenVersion, Typ: service.TokenTypAccess,
		RegisteredClaims: jwt.RegisteredClaims{IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))},
	})
	old := cache.BuildUserAuthState(user)
	if err := repo.BatchUpdateStatus([]uint{user.ID}, constants.UserStatusDisabled); err != nil {
		t.Fatal(err)
	}
	if err := cache.SetUserAuthState(context.Background(), old); err != nil {
		t.Fatal(err)
	}
	if got := runUserMiddleware(t, repo, signed); got != 401 {
		t.Fatalf("disabled account must not be authorized by stale active cache; got %d", got)
	}
}

func TestAdminJWTMiddlewareDoesNotRestoreObsoleteSuperPermission(t *testing.T) {
	setupObsoleteAuthSnapshotTest(t)
	dsn := fmt.Sprintf("file:admin_middleware_auth_%d?mode=memory&cache=shared", time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.Admin{}); err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	repo := repository.NewAdminRepository(db)
	admin := &models.Admin{Username: "synthetic-admin", PasswordHash: "synthetic", IsSuper: true, CreatedAt: time.Now()}
	if err := repo.Create(admin); err != nil {
		t.Fatal(err)
	}
	old := cache.BuildAdminAuthState(admin)
	now := time.Now()
	signed := signToken(t, service.JWTClaims{
		AdminID: admin.ID, Username: admin.Username, TokenVersion: admin.TokenVersion, Typ: service.TokenTypAccess,
		RegisteredClaims: jwt.RegisteredClaims{IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))},
	})
	admin.IsSuper = false
	admin.Username = "renamed-synthetic-admin"
	if err := repo.Update(admin); err != nil {
		t.Fatal(err)
	}
	if err := cache.SetAdminAuthState(context.Background(), old); err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(JWTAuthMiddleware(middlewareTestSecret, repo))
	r.GET("/admin/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"is_super": c.GetBool(adminIsSuperContextKey), "username": c.GetString("username")})
	})
	run := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/admin/ping", nil)
		req.Header.Set(authHeaderKey, "Bearer "+signed)
		r.ServeHTTP(w, req)
		return w
	}
	w := run()
	var got struct {
		IsSuper  bool   `json:"is_super"`
		Username string `json:"username"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.IsSuper || got.Username != admin.Username {
		t.Fatal("obsolete cached privilege or username survived current database state")
	}
	if err := repo.Delete(admin.ID); err != nil {
		t.Fatal(err)
	}
	if err := cache.SetAdminAuthState(context.Background(), old); err != nil {
		t.Fatal(err)
	}
	w = run()
	var denied struct {
		StatusCode int `json:"status_code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &denied); err != nil {
		t.Fatal(err)
	}
	if denied.StatusCode != 401 {
		t.Fatalf("deleted admin must remain denied, got %d", denied.StatusCode)
	}
}
