package router

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"

	"github.com/redis/go-redis/v9"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestKeyByIPAndJSONField(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/auth", strings.NewReader(`{"email":" Test@Example.com "}`))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Request.RemoteAddr = "1.2.3.4:5678"

	key := KeyByIPAndJSONField("email")(c)
	if key != "test@example.com|1.2.3.4" {
		t.Fatalf("key want test@example.com|1.2.3.4 got %s", key)
	}

	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		t.Fatalf("read body after key extraction failed: %v", err)
	}
	if !strings.Contains(string(body), "Test@Example.com") {
		t.Fatalf("request body should be restored after reading field")
	}
}

func TestRateLimitMiddlewareWithoutClient(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	r.Use(RateLimitMiddleware(nil, RateLimitRule{WindowSeconds: 60, MaxRequests: 1}, KeyByIP))
	r.GET("/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ping", nil)
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("status want 200 got %d", w.Code)
	}
	if !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("expected handler response body, got %s", w.Body.String())
	}
}

func TestKeyByIPAndJSONFieldRejectsOversizedBody(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	payload := strings.Repeat("x", rateLimitIdentityBodyMaxBytes+1)
	c.Request = httptest.NewRequest(http.MethodPost, "/auth", strings.NewReader(payload))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Request.RemoteAddr = "1.2.3.4:5678"

	key := KeyByIPAndJSONField("email")(c)
	if key != "" {
		t.Fatalf("oversized request must not produce an identity key, got %q", key)
	}
	if !c.IsAborted() {
		t.Fatal("oversized login body must abort the request")
	}
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status want 413 got %d", w.Code)
	}
}

func TestRateLimitMiddlewareStopsAfterIdentityBodyAbort(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	called := false
	client := redis.NewClient(&redis.Options{Addr: "127.0.0.1:1"})
	defer client.Close()
	r.Use(RateLimitMiddleware(client, RateLimitRule{WindowSeconds: 60, MaxRequests: 1}, KeyByIPAndJSONField("email")))
	r.POST("/login", func(c *gin.Context) {
		called = true
		c.Status(http.StatusOK)
	})

	w := httptest.NewRecorder()
	payload := strings.Repeat("x", rateLimitIdentityBodyMaxBytes+1)
	r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(payload)))
	if called {
		t.Fatal("oversized request must not reach downstream login handler")
	}
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status want 413 got %d", w.Code)
	}
}

func TestRateLimitMiddlewareWithoutRedisStillBoundsLoginBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	called := false
	r.Use(RateLimitMiddleware(nil, RateLimitRule{WindowSeconds: 60, MaxRequests: 1}, KeyByIPAndJSONField("email")))
	r.POST("/login", func(c *gin.Context) {
		called = true
		c.Status(http.StatusOK)
	})

	w := httptest.NewRecorder()
	payload := strings.Repeat("x", rateLimitIdentityBodyMaxBytes+1)
	r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(payload)))
	if called {
		t.Fatal("oversized request must not reach login handler when Redis is unavailable")
	}
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status want 413 got %d", w.Code)
	}
}

func TestRateLimitRedisKeyHashesSensitiveIdentity(t *testing.T) {
	secret := "sk_live_sensitive_api_key_123456"
	identity := "seller@example.com|203.0.113.9"
	first := rateLimitRedisKey("upstream", secret)
	second := rateLimitRedisKey("upstream", secret)
	other := rateLimitRedisKey("upstream", "different-secret")
	field := rateLimitRedisKey("login", identity)

	if first != second {
		t.Fatal("same rate-limit identity must produce a stable Redis key")
	}
	if first == other {
		t.Fatal("different rate-limit identities must produce different Redis keys")
	}
	for _, raw := range []string{secret, "seller@example.com", "203.0.113.9"} {
		if strings.Contains(first, raw) || strings.Contains(field, raw) {
			t.Fatalf("Redis key must not expose raw identity %q", raw)
		}
	}
	if first == field {
		t.Fatal("different rate-limit prefixes must remain isolated")
	}
}

func TestRateLimitMiddlewareDisabledStillBoundsLoginBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	called := false
	r.Use(RateLimitMiddleware(nil, RateLimitRule{}, KeyByIPAndJSONField("email")))
	r.POST("/login", func(c *gin.Context) {
		called = true
		c.Status(http.StatusOK)
	})

	w := httptest.NewRecorder()
	payload := strings.Repeat("x", rateLimitIdentityBodyMaxBytes+1)
	r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/login", strings.NewReader(payload)))
	if called {
		t.Fatal("oversized request must not reach login handler when rate limiting is disabled")
	}
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status want 413 got %d", w.Code)
	}
}

func TestToInt64(t *testing.T) {
	cases := []struct {
		name  string
		input interface{}
		want  int64
		ok    bool
	}{
		{name: "int64", input: int64(10), want: 10, ok: true},
		{name: "int", input: int(11), want: 11, ok: true},
		{name: "uint8", input: uint8(12), want: 12, ok: true},
		{name: "float64", input: float64(13.9), want: 13, ok: true},
		{name: "string", input: "bad", want: 0, ok: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := toInt64(tc.input)
			if ok != tc.ok {
				t.Fatalf("ok want %v got %v", tc.ok, ok)
			}
			if got != tc.want {
				t.Fatalf("value want %d got %d", tc.want, got)
			}
		})
	}
}
