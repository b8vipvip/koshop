package router

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dujiao-next/internal/repository"
	"github.com/gin-gonic/gin"
)

func TestResolveAllowedOrigin(t *testing.T) {
	got := resolveAllowedOrigin("https://example.com", []string{"*"}, false)
	if got != "*" {
		t.Fatalf("wildcard without credentials should return *, got %s", got)
	}

	got = resolveAllowedOrigin("https://example.com", []string{"*"}, true)
	if got != "" {
		t.Fatalf("wildcard with credentials must reject arbitrary origin, got %s", got)
	}

	got = resolveAllowedOrigin("https://a.example.com", []string{"https://a.example.com", "https://b.example.com"}, false)
	if got != "https://a.example.com" {
		t.Fatalf("allow-list should return matched origin, got %s", got)
	}

	got = resolveAllowedOrigin("https://a.example.com", []string{"https://a.example.com"}, true)
	if got != "https://a.example.com" {
		t.Fatalf("exact allow-list should work with credentials, got %s", got)
	}

	got = resolveAllowedOrigin("https://x.example.com", []string{"https://a.example.com"}, false)
	if got != "" {
		t.Fatalf("unmatched origin should be empty, got %s", got)
	}
}

func TestRequestIDMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	r.Use(RequestIDMiddleware())
	r.GET("/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"request_id": getRequestID(c)})
	})

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ping", nil)
	req.Header.Set(requestIDHeader, "req-123")
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("status want 200 got %d", w.Code)
	}
	if w.Header().Get(requestIDHeader) != "req-123" {
		t.Fatalf("response request id want req-123 got %s", w.Header().Get(requestIDHeader))
	}
	var resp map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if resp["request_id"] != "req-123" {
		t.Fatalf("context request id want req-123 got %s", resp["request_id"])
	}

	w2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodGet, "/ping", nil)
	r.ServeHTTP(w2, req2)
	generated := w2.Header().Get(requestIDHeader)
	if generated == "" {
		t.Fatalf("generated request id should not be empty")
	}
	if resp := strings.TrimSpace(generated); resp == "" {
		t.Fatalf("generated request id should not be blank")
	}
}

func TestJWTAuthMiddlewareMissingSecret(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	r.Use(JWTAuthMiddleware("", nil))
	r.GET("/admin/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/ping", nil)
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("status want 200 got %d", w.Code)
	}
	var resp struct {
		StatusCode int `json:"status_code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if resp.StatusCode != 401 {
		t.Fatalf("status_code want 401 got %d", resp.StatusCode)
	}
}

type missingHeaderUserRepository struct { repository.UserRepository }

func TestAffiliateFinanceNoStoreRunsBeforeUserJWTAuth(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	apiV1 := r.Group("/api/v1")
	user := apiV1.Group("")
	user.Use(AffiliateFinanceNoStoreMiddleware(), UserJWTAuthMiddleware("test-secret", missingHeaderUserRepository{}))
	user.GET("/affiliate/dashboard", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	user.GET("/me", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	finance := httptest.NewRecorder()
	r.ServeHTTP(finance, httptest.NewRequest(http.MethodGet, "/api/v1/affiliate/dashboard", nil))
	if finance.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unauthenticated affiliate response must be no-store, got %q", finance.Header().Get("Cache-Control"))
	}
	var financeBody map[string]any
	if err := json.Unmarshal(finance.Body.Bytes(), &financeBody); err != nil {
		t.Fatalf("decode finance response: %v", err)
	}
	if financeBody["status_code"] != float64(401) {
		t.Fatalf("unauthenticated finance request must remain rejected, got %#v", financeBody)
	}

	ordinary := httptest.NewRecorder()
	r.ServeHTTP(ordinary, httptest.NewRequest(http.MethodGet, "/api/v1/me", nil))
	if ordinary.Header().Get("Cache-Control") == "no-store" {
		t.Fatal("affiliate finance cache policy unexpectedly changed unrelated user route")
	}

	channel := apiV1.Group("/channel")
	channel.Use(AffiliateFinanceNoStoreMiddleware(), func(c *gin.Context) {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid channel credential"})
	})
	channel.GET("/affiliate/dashboard", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	channel.GET("/me", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	channelFinance := httptest.NewRecorder()
	r.ServeHTTP(channelFinance, httptest.NewRequest(http.MethodGet, "/api/v1/channel/affiliate/dashboard", nil))
	if channelFinance.Code != http.StatusUnauthorized || channelFinance.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unauthenticated channel finance response must remain rejected and no-store, status=%d cache=%q", channelFinance.Code, channelFinance.Header().Get("Cache-Control"))
	}
	channelOrdinary := httptest.NewRecorder()
	r.ServeHTTP(channelOrdinary, httptest.NewRequest(http.MethodGet, "/api/v1/channel/me", nil))
	if channelOrdinary.Header().Get("Cache-Control") == "no-store" {
		t.Fatal("affiliate finance cache policy unexpectedly changed unrelated channel route")
	}
}
