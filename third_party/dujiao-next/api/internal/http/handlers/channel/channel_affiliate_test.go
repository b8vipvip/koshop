package channel

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/provider"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/service"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type channelAffiliateTestResponse struct {
	StatusCode int            `json:"status_code"`
	Msg        string         `json:"msg"`
	Data       map[string]any `json:"data"`
	ErrorCode  string         `json:"error_code"`
}

func setupChannelAffiliateHandlerTest(t *testing.T) (*gorm.DB, *httptest.Server) {
	t.Helper()

	dsn := fmt.Sprintf("file:channel_affiliate_%d?mode=memory&cache=shared", time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite failed: %v", err)
	}
	if err := db.AutoMigrate(
		&models.User{},
		&models.UserOAuthIdentity{},
        &models.ChannelClient{},
		&models.EmailVerifyCode{},
		&models.Setting{},
		&models.Order{},
		&models.OrderItem{},
		&models.Fulfillment{},
		&models.AffiliateProfile{},
		&models.AffiliateClick{},
		&models.AffiliateCommission{},
		&models.AffiliateWithdrawRequest{},
	); err != nil {
		t.Fatalf("auto migrate failed: %v", err)
	}
	models.DB = db

	userRepo := repository.NewUserRepository(db)
	identityRepo := repository.NewUserOAuthIdentityRepository(db)
	emailVerifyRepo := repository.NewEmailVerifyCodeRepository(db)
	settingRepo := repository.NewSettingRepository(db)
	orderRepo := repository.NewOrderRepository(db)
	affiliateRepo := repository.NewAffiliateRepository(db)

	settingSvc := service.NewSettingService(settingRepo)
	if _, err := settingSvc.UpdateAffiliateSetting(service.AffiliateSetting{
		Enabled:           true,
		CommissionRate:    10,
		ConfirmDays:       7,
		MinWithdrawAmount: 10,
		WithdrawChannels:  []string{"alipay", "wechat", "bank"},
	}); err != nil {
		t.Fatalf("enable affiliate setting failed: %v", err)
	}

	affiliateSvc := service.NewAffiliateService(affiliateRepo, userRepo, orderRepo, nil, settingSvc)
	userAuthSvc := service.NewUserAuthService(&config.Config{}, userRepo, identityRepo, emailVerifyRepo, nil, nil, nil)

	handler := New(&provider.Container{
		UserRepo:              userRepo,
		UserOAuthIdentityRepo: identityRepo,
		EmailVerifyCodeRepo:   emailVerifyRepo,
		SettingRepo:           settingRepo,
		OrderRepo:             orderRepo,
		AffiliateRepo:         affiliateRepo,
		UserAuthService:       userAuthSvc,
		SettingService:        settingSvc,
		AffiliateService:      affiliateSvc,
	})

    channelRepo:=repository.NewChannelClientRepository(db)
    client:=&models.ChannelClient{Name:"synthetic fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
    if err:=channelRepo.Create(client);err!=nil{t.Fatal(err)}
    handler.ChannelClientService=service.NewChannelClientService(channelRepo,"fixture")
    proof:=service.NewChannelCredentialProof(client)
    gin.SetMode(gin.TestMode)
    router:=gin.New()
    // Handler fixture represents middleware-verified synthetic authority.
    router.Use(func(c *gin.Context){c.Set(service.ChannelCredentialContextKey,proof);c.Next()})
	router.POST("/api/v1/channel/affiliate/click", handler.TrackAffiliateClick)
	router.POST("/api/v1/channel/affiliate/open", handler.OpenAffiliate)
	router.GET("/api/v1/channel/affiliate/dashboard", handler.GetAffiliateDashboard)
	router.GET("/api/v1/channel/affiliate/commissions", handler.ListAffiliateCommissions)
	router.GET("/api/v1/channel/affiliate/withdraws", handler.ListAffiliateWithdraws)
	router.POST("/api/v1/channel/affiliate/withdraws", handler.ApplyAffiliateWithdraw)

	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return db, server
}

func decodeChannelAffiliateResponse(t *testing.T, resp *http.Response) channelAffiliateTestResponse {
	t.Helper()

	var payload channelAffiliateTestResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatalf("decode response failed: %v", err)
	}
	return payload
}

func TestChannelAffiliateOpenAndDashboard(t *testing.T) {
	db, server := setupChannelAffiliateHandlerTest(t)

	raw, err := json.Marshal(map[string]any{
		"telegram_user_id": "998877",
		"username":         "channel_affiliate_user",
	})
	if err != nil {
		t.Fatalf("marshal request failed: %v", err)
	}

	resp, err := http.Post(server.URL+"/api/v1/channel/affiliate/open", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("post affiliate open failed: %v", err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected http status 200, got %d", resp.StatusCode)
	}
	if got:=resp.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("affiliate open response Cache-Control=%q",got)}

	payload := decodeChannelAffiliateResponse(t, resp)
	if payload.StatusCode != 0 {
		t.Fatalf("expected status_code=0, got %d", payload.StatusCode)
	}
	if payload.Data["code"] == "" {
		t.Fatalf("expected affiliate code in open response, got=%v", payload.Data["code"])
	}

	var identity models.UserOAuthIdentity
	if err := db.Where("provider = ? AND provider_user_id = ?", constants.UserOAuthProviderTelegram, "998877").First(&identity).Error; err != nil {
		t.Fatalf("expected telegram identity to be provisioned: %v", err)
	}

	dashboardResp, err := http.Get(server.URL + "/api/v1/channel/affiliate/dashboard?channel_user_id=998877")
	if err != nil {
		t.Fatalf("get affiliate dashboard failed: %v", err)
	}
	t.Cleanup(func() { _ = dashboardResp.Body.Close() })
	if dashboardResp.StatusCode != http.StatusOK {
		t.Fatalf("expected dashboard http status 200, got %d", dashboardResp.StatusCode)
	}
	if got:=dashboardResp.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("affiliate dashboard Cache-Control=%q",got)}

	dashboardPayload := decodeChannelAffiliateResponse(t, dashboardResp)
	if opened, ok := dashboardPayload.Data["opened"].(bool); !ok || !opened {
		t.Fatalf("expected opened=true, got=%v", dashboardPayload.Data["opened"])
	}
	if dashboardPayload.Data["affiliate_code"] == "" {
		t.Fatalf("expected affiliate_code in dashboard response, got=%v", dashboardPayload.Data["affiliate_code"])
	}
	if dashboardPayload.Data["click_count"] != float64(0) {
		t.Fatalf("expected click_count=0, got=%v", dashboardPayload.Data["click_count"])
	}
	if dashboardPayload.Data["min_withdraw_amount"] != float64(10) {
		t.Fatalf("expected min_withdraw_amount=10, got=%v", dashboardPayload.Data["min_withdraw_amount"])
	}
	withdrawChannels, ok := dashboardPayload.Data["withdraw_channels"].([]any)
	if !ok || len(withdrawChannels) != 3 {
		t.Fatalf("expected 3 withdraw channels, got=%T len=%d", dashboardPayload.Data["withdraw_channels"], len(withdrawChannels))
	}
}

func TestChannelAffiliateListsCommissionAndWithdrawRecords(t *testing.T) {
	db, server := setupChannelAffiliateHandlerTest(t)

	user := models.User{
		Email:     "affiliate-bot@example.com",
		Status:    constants.UserStatusActive,
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("create user failed: %v", err)
	}
	identity := models.UserOAuthIdentity{
		UserID:         user.ID,
		Provider:       constants.UserOAuthProviderTelegram,
		ProviderUserID: "556677",
		CreatedAt:      time.Now(),
		UpdatedAt:      time.Now(),
	}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatalf("create identity failed: %v", err)
	}
	profile := models.AffiliateProfile{
		UserID:        user.ID,
		AffiliateCode: "AFFTEST01",
		Status:        constants.AffiliateProfileStatusActive,
		CreatedAt:     time.Now(),
		UpdatedAt:     time.Now(),
	}
	if err := db.Create(&profile).Error; err != nil {
		t.Fatalf("create profile failed: %v", err)
	}
	order := models.Order{
		UserID:         user.ID,
		OrderNo:        "DJ-AFF-001",
		Status:         constants.OrderStatusPaid,
		Currency:       "CNY",
		OriginalAmount: models.NewMoneyFromDecimal(decimal.RequireFromString("100.00")),
		TotalAmount:    models.NewMoneyFromDecimal(decimal.RequireFromString("100.00")),
		CreatedAt:      time.Now(),
		UpdatedAt:      time.Now(),
	}
	if err := db.Create(&order).Error; err != nil {
		t.Fatalf("create order failed: %v", err)
	}
	commission := models.AffiliateCommission{
		AffiliateProfileID: profile.ID,
		OrderID:            order.ID,
		CommissionType:     constants.AffiliateCommissionTypeOrder,
		BaseAmount:         models.NewMoneyFromDecimal(decimal.RequireFromString("100.00")),
		RatePercent:        models.NewMoneyFromDecimal(decimal.RequireFromString("10.00")),
		CommissionAmount:   models.NewMoneyFromDecimal(decimal.RequireFromString("10.00")),
		Status:             constants.AffiliateCommissionStatusAvailable,
		CreatedAt:          time.Now(),
		UpdatedAt:          time.Now(),
	}
	if err := db.Create(&commission).Error; err != nil {
		t.Fatalf("create commission failed: %v", err)
	}
	withdraw := models.AffiliateWithdrawRequest{
		AffiliateProfileID: profile.ID,
		Amount:             models.NewMoneyFromDecimal(decimal.RequireFromString("10.00")),
		Channel:            "alipay",
		Account:            "demo@pay.test",
		Status:             constants.AffiliateWithdrawStatusPendingReview,
		CreatedAt:          time.Now(),
		UpdatedAt:          time.Now(),
	}
	if err := db.Create(&withdraw).Error; err != nil {
		t.Fatalf("create withdraw failed: %v", err)
	}

	commissionResp, err := http.Get(server.URL + "/api/v1/channel/affiliate/commissions?channel_user_id=556677")
	if err != nil {
		t.Fatalf("get commissions failed: %v", err)
	}
	t.Cleanup(func() { _ = commissionResp.Body.Close() })
	if commissionResp.StatusCode != http.StatusOK {
		t.Fatalf("expected commissions http status 200, got %d", commissionResp.StatusCode)
	}
	if got:=commissionResp.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("affiliate commissions Cache-Control=%q",got)}
	commissionPayload := decodeChannelAffiliateResponse(t, commissionResp)
	items, ok := commissionPayload.Data["items"].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("expected 1 commission item, got=%T len=%d", commissionPayload.Data["items"], len(items))
	}
	item, ok := items[0].(map[string]any)
	if !ok {
		t.Fatalf("expected commission item map, got=%T", items[0])
	}
	if item["order_no"] != "DJ-AFF-001" {
		t.Fatalf("expected order_no=DJ-AFF-001, got=%v", item["order_no"])
	}
	if item["commission_amount"] != "10.00" {
		t.Fatalf("expected commission_amount=10.00, got=%v", item["commission_amount"])
	}

	withdrawResp, err := http.Get(server.URL + "/api/v1/channel/affiliate/withdraws?channel_user_id=556677")
	if err != nil {
		t.Fatalf("get withdraws failed: %v", err)
	}
	t.Cleanup(func() { _ = withdrawResp.Body.Close() })
	if withdrawResp.StatusCode != http.StatusOK {
		t.Fatalf("expected withdraws http status 200, got %d", withdrawResp.StatusCode)
	}
	if got:=withdrawResp.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("affiliate withdraw history Cache-Control=%q",got)}
	withdrawPayload := decodeChannelAffiliateResponse(t, withdrawResp)
	withdrawItems, ok := withdrawPayload.Data["items"].([]any)
	if !ok || len(withdrawItems) != 1 {
		t.Fatalf("expected 1 withdraw item, got=%T len=%d", withdrawPayload.Data["items"], len(withdrawItems))
	}
	withdrawItem, ok := withdrawItems[0].(map[string]any)
	if !ok {
		t.Fatalf("expected withdraw item map, got=%T", withdrawItems[0])
	}
	if withdrawItem["channel"] != "alipay" {
		t.Fatalf("expected withdraw channel=alipay, got=%v", withdrawItem["channel"])
	}
	if withdrawItem["amount"] != "10.00" {
		t.Fatalf("expected withdraw amount=10.00, got=%v", withdrawItem["amount"])
	}
}

func TestChannelAffiliateTrackClick(t *testing.T) {
	db, server := setupChannelAffiliateHandlerTest(t)

	raw, err := json.Marshal(map[string]any{
		"channel_user_id": "445566",
		"affiliate_code":  "AFFCLICK1",
		"visitor_key":     "445566",
		"landing_path":    "/telegram/start",
		"referrer":        "telegram_deep_link",
	})
	if err != nil {
		t.Fatalf("marshal click request failed: %v", err)
	}

	resp, err := http.Post(server.URL+"/api/v1/channel/affiliate/click", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("post affiliate click failed: %v", err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected click http status 200, got %d", resp.StatusCode)
	}

	payload := decodeChannelAffiliateResponse(t, resp)
	if payload.StatusCode != 0 {
		t.Fatalf("expected status_code=0, got %d", payload.StatusCode)
	}

	user := models.User{
		Email:        "affiliate-click@example.com",
		PasswordHash: "telegram-auto",
		Status:       constants.UserStatusActive,
		CreatedAt:    time.Now(),
		UpdatedAt:    time.Now(),
	}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("create unrelated user failed: %v", err)
	}
	profile := models.AffiliateProfile{
		UserID:        user.ID,
		AffiliateCode: "AFFCLICK1",
		Status:        constants.AffiliateProfileStatusActive,
		CreatedAt:     time.Now(),
		UpdatedAt:     time.Now(),
	}
	if err := db.Save(&profile).Error; err != nil {
		t.Fatalf("save affiliate profile failed: %v", err)
	}

	raw, err = json.Marshal(map[string]any{
		"channel_user_id": "445566",
		"affiliate_code":  "AFFCLICK1",
		"visitor_key":     "445566",
		"landing_path":    "/telegram/start",
		"referrer":        "telegram_deep_link",
	})
	if err != nil {
		t.Fatalf("marshal second click request failed: %v", err)
	}
	resp2, err := http.Post(server.URL+"/api/v1/channel/affiliate/click", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("post second affiliate click failed: %v", err)
	}
	t.Cleanup(func() { _ = resp2.Body.Close() })
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("expected second click http status 200, got %d", resp2.StatusCode)
	}

	var clickCount int64
	if err := db.Model(&models.AffiliateClick{}).Where("visitor_key = ?", "445566").Count(&clickCount).Error; err != nil {
		t.Fatalf("count affiliate clicks failed: %v", err)
	}
	if clickCount != 1 {
		t.Fatalf("expected 1 affiliate click, got %d", clickCount)
	}
}

func TestChannelAffiliateApplyWithdraw(t *testing.T) {
	db, server := setupChannelAffiliateHandlerTest(t)

	user := models.User{
		Email:     "affiliate-withdraw@example.com",
		Status:    constants.UserStatusActive,
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("create user failed: %v", err)
	}
	identity := models.UserOAuthIdentity{
		UserID:         user.ID,
		Provider:       constants.UserOAuthProviderTelegram,
		ProviderUserID: "667788",
		CreatedAt:      time.Now(),
		UpdatedAt:      time.Now(),
	}
	if err := db.Create(&identity).Error; err != nil {
		t.Fatalf("create identity failed: %v", err)
	}
	profile := models.AffiliateProfile{
		UserID:        user.ID,
		AffiliateCode: "AFFWD001",
		Status:        constants.AffiliateProfileStatusActive,
		CreatedAt:     time.Now(),
		UpdatedAt:     time.Now(),
	}
	if err := db.Create(&profile).Error; err != nil {
		t.Fatalf("create profile failed: %v", err)
	}
	order := models.Order{
		UserID:         user.ID,
		OrderNo:        "DJ-AFF-WD-001",
		Status:         constants.OrderStatusPaid,
		Currency:       "CNY",
		OriginalAmount: models.NewMoneyFromDecimal(decimal.RequireFromString("200.00")),
		TotalAmount:    models.NewMoneyFromDecimal(decimal.RequireFromString("200.00")),
		CreatedAt:      time.Now(),
		UpdatedAt:      time.Now(),
	}
	if err := db.Create(&order).Error; err != nil {
		t.Fatalf("create order failed: %v", err)
	}
	commission := models.AffiliateCommission{
		AffiliateProfileID: profile.ID,
		OrderID:            order.ID,
		CommissionType:     constants.AffiliateCommissionTypeOrder,
		BaseAmount:         models.NewMoneyFromDecimal(decimal.RequireFromString("200.00")),
		RatePercent:        models.NewMoneyFromDecimal(decimal.RequireFromString("10.00")),
		CommissionAmount:   models.NewMoneyFromDecimal(decimal.RequireFromString("20.00")),
		Status:             constants.AffiliateCommissionStatusAvailable,
		CreatedAt:          time.Now(),
		UpdatedAt:          time.Now(),
	}
	if err := db.Create(&commission).Error; err != nil {
		t.Fatalf("create commission failed: %v", err)
	}

	raw, err := json.Marshal(map[string]any{
		"channel_user_id": "667788",
        "request_id":"7f16f8a3-0c35-4d05-a3fc-bb39418710b2",
		"amount":          "12.00",
		"channel":         "alipay",
		"account":         "demo@pay.test",
	})
	if err != nil {
		t.Fatalf("marshal withdraw request failed: %v", err)
	}

    // Channel withdrawals must not fall back to the legacy unkeyed path.
    // Missing identity is rejected before reserving or mutating commission rows.
    missingIDRaw, err := json.Marshal(map[string]any{
        "channel_user_id": "667788",
        "amount": "12.00",
        "channel": "alipay",
        "account": "demo@pay.test",
    })
    if err != nil {
        t.Fatal(err)
    }
    missingIDResp, err := http.Post(server.URL+"/api/v1/channel/affiliate/withdraws", "application/json", bytes.NewReader(missingIDRaw))
    if err != nil {
        t.Fatal(err)
    }
    defer missingIDResp.Body.Close()
    if missingIDResp.StatusCode != http.StatusBadRequest {
        t.Fatalf("missing request_id HTTP status=%d", missingIDResp.StatusCode)
    }
    if got := missingIDResp.Header.Get("Cache-Control"); got != "no-store" {
        t.Fatalf("missing request_id rejection Cache-Control=%q", got)
    }
    missingIDPayload := decodeChannelAffiliateResponse(t, missingIDResp)
    if missingIDPayload.ErrorCode != "affiliate_withdraw_request_invalid" {
        t.Fatalf("missing request_id error_code=%q", missingIDPayload.ErrorCode)
    }
    var missingIDWithdrawCount int64
    if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&missingIDWithdrawCount).Error; err != nil || missingIDWithdrawCount != 0 {
        t.Fatalf("missing request_id created %d withdrawal rows (err=%v)", missingIDWithdrawCount, err)
    }
    var missingIDCommission models.AffiliateCommission
    if err := db.First(&missingIDCommission, commission.ID).Error; err != nil {
        t.Fatal(err)
    }
    if missingIDCommission.Status != constants.AffiliateCommissionStatusAvailable || missingIDCommission.WithdrawRequestID != nil {
        t.Fatalf("missing request_id mutated commission ledger: status=%q withdraw_id=%v", missingIDCommission.Status, missingIDCommission.WithdrawRequestID)
    }

    // A present but malformed request identity is also rejected before
    // any reservation or commission mutation.
    malformedIDRaw, err := json.Marshal(map[string]any{
        "channel_user_id": "668899",
        "request_id": "not-a-uuid",
        "amount": "12.00",
        "channel": "alipay",
        "account": "demo@pay.test",
    })
    if err != nil {
        t.Fatal(err)
    }
    malformedIDResp, err := http.Post(server.URL+"/api/v1/channel/affiliate/withdraws", "application/json", bytes.NewReader(malformedIDRaw))
    if err != nil {
        t.Fatal(err)
    }
    defer malformedIDResp.Body.Close()
    if malformedIDResp.StatusCode != http.StatusBadRequest {
        t.Fatalf("malformed request_id HTTP status=%d", malformedIDResp.StatusCode)
    }
    if got := malformedIDResp.Header.Get("Cache-Control"); got != "no-store" {
        t.Fatalf("malformed request_id rejection Cache-Control=%q", got)
    }
    malformedIDPayload := decodeChannelAffiliateResponse(t, malformedIDResp)
    if malformedIDPayload.ErrorCode != "affiliate_withdraw_request_invalid" {
        t.Fatalf("malformed request_id error_code=%q", malformedIDPayload.ErrorCode)
    }
    // Malformed identities must be rejected before Telegram OAuth identity
    // provisioning, not merely before the commission reservation.
    var malformedIdentity models.UserOAuthIdentity
    err = db.Where("provider = ? AND provider_user_id = ?", constants.UserOAuthProviderTelegram, "668899").First(&malformedIdentity).Error
    if !errors.Is(err, gorm.ErrRecordNotFound) {
        t.Fatalf("malformed request_id provisioned a channel identity: identity=%#v err=%v", malformedIdentity, err)
    }
    if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&missingIDWithdrawCount).Error; err != nil || missingIDWithdrawCount != 0 {
        t.Fatalf("malformed request_id created %d withdrawal rows (err=%v)", missingIDWithdrawCount, err)
    }
    if err := db.First(&missingIDCommission, commission.ID).Error; err != nil {
        t.Fatal(err)
    }
    if missingIDCommission.Status != constants.AffiliateCommissionStatusAvailable || missingIDCommission.WithdrawRequestID != nil {
        t.Fatalf("malformed request_id mutated commission ledger: status=%q withdraw_id=%v", missingIDCommission.Status, missingIDCommission.WithdrawRequestID)
    }

    // Nil UUIDs are syntactically shaped but are not valid request identities.
    nilIDRaw,err:=json.Marshal(map[string]any{"channel_user_id":"669900","request_id":"00000000-0000-0000-0000-000000000000","amount":"12.00","channel":"alipay","account":"demo@pay.test"})
    if err!=nil{t.Fatal(err)}
    nilIDResp,err:=http.Post(server.URL+"/api/v1/channel/affiliate/withdraws","application/json",bytes.NewReader(nilIDRaw))
    if err!=nil{t.Fatal(err)}
    defer nilIDResp.Body.Close()
    if nilIDResp.StatusCode!=http.StatusBadRequest{t.Fatalf("nil UUID HTTP status=%d",nilIDResp.StatusCode)}
    if nilIDResp.Header.Get("Cache-Control")!="no-store"{t.Fatal("nil UUID rejection response cacheable")}
    nilPayload:=decodeChannelAffiliateResponse(t,nilIDResp)
    if nilPayload.ErrorCode!="affiliate_withdraw_request_invalid"{t.Fatalf("nil UUID error_code=%q",nilPayload.ErrorCode)}
    var nilIdentity models.UserOAuthIdentity
    err=db.Where("provider = ? AND provider_user_id = ?",constants.UserOAuthProviderTelegram,"669900").First(&nilIdentity).Error
    if !errors.Is(err,gorm.ErrRecordNotFound){t.Fatalf("nil UUID provisioned channel identity: %#v err=%v",nilIdentity,err)}

    // This is the same valid authenticated route with an out-of-contract
    // decimal scale; parsing must reject before provisioning/reservation.
    invalidRaw,err:=json.Marshal(map[string]any{"channel_user_id":"667788","request_id":"7f16f8a3-0c35-4d05-a3fc-bb39418710f2","amount":"12.0000000000000000000","channel":"alipay","account":"demo@pay.test"})
    if err!=nil{t.Fatal(err)}
    invalidResp,err:=http.Post(server.URL+"/api/v1/channel/affiliate/withdraws","application/json",bytes.NewReader(invalidRaw))
    if err!=nil{t.Fatal(err)}
    defer invalidResp.Body.Close()
    if invalidResp.StatusCode!=http.StatusBadRequest{t.Errorf("invalid scale HTTP status=%d",invalidResp.StatusCode)}
    if got:=invalidResp.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("invalid withdrawal rejection Cache-Control=%q",got)}
    var invalidCount int64
    if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&invalidCount).Error;err!=nil||invalidCount!=0{t.Fatalf("invalid scale created %d financial rows",invalidCount)}
	resp, err := http.Post(server.URL+"/api/v1/channel/affiliate/withdraws", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("post affiliate withdraw failed: %v", err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected withdraw apply http status 200, got %d", resp.StatusCode)
	}
	if got:=resp.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("affiliate withdrawal receipt Cache-Control=%q",got)}

	payload := decodeChannelAffiliateResponse(t, resp)
	if payload.StatusCode != 0 {
		t.Fatalf("expected status_code=0, got %d", payload.StatusCode)
	}
	if payload.Data["status"] != constants.AffiliateWithdrawStatusPendingReview {
		t.Fatalf("expected pending_review status, got=%v", payload.Data["status"])
	}
	if payload.Data["amount"] != "12.00" {
		t.Fatalf("expected amount=12.00, got=%v", payload.Data["amount"])
	}

    replay,err:=http.Post(server.URL+"/api/v1/channel/affiliate/withdraws","application/json",bytes.NewReader(raw))
    if err!=nil{t.Fatal(err)};defer replay.Body.Close()
    if replay.StatusCode!=http.StatusOK{t.Fatalf("exact replay status=%d",replay.StatusCode)}
    if got:=replay.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("affiliate withdrawal replay Cache-Control=%q",got)}
    receipt:=decodeChannelAffiliateResponse(t,replay)
    if receipt.StatusCode!=0||receipt.Data["id"]!=payload.Data["id"]||receipt.Data["request_id"]!="7f16f8a3-0c35-4d05-a3fc-bb39418710b2"||receipt.Data["request_replay"]!=true{t.Fatalf("wrong receipt %#v",receipt.Data)}
	var withdrawCount int64
	if err := db.Model(&models.AffiliateWithdrawRequest{}).Where("affiliate_profile_id = ?", profile.ID).Count(&withdrawCount).Error; err != nil {
		t.Fatalf("count withdraw requests failed: %v", err)
	}
	if withdrawCount != 1 {
		t.Fatalf("expected 1 withdraw request, got %d", withdrawCount)
	}
    if err:=db.Model(&models.ChannelClient{}).Where("channel_key = ?","fixture-key").Update("status",0).Error;err!=nil{t.Fatal(err)}
    rejected,err:=http.Post(server.URL+"/api/v1/channel/affiliate/withdraws","application/json",bytes.NewReader(raw))
    if err!=nil{t.Fatal(err)};defer rejected.Body.Close()
    if rejected.StatusCode!=http.StatusForbidden{t.Fatalf("stale credential status %d",rejected.StatusCode)}
    if got:=rejected.Header.Get("Cache-Control");got!="no-store"{t.Fatalf("stale credential rejection Cache-Control=%q",got)}
    if err:=db.Model(&models.AffiliateWithdrawRequest{}).Where("affiliate_profile_id = ?",profile.ID).Count(&withdrawCount).Error;err!=nil||withdrawCount!=1{t.Fatal("stale credential created another reservation")}

}


func TestChannelAffiliatePrivateEndpointsSetNoStoreOnEarlyRejections(t *testing.T) {
    db, server := setupChannelAffiliateHandlerTest(t)
    cases := []struct {
        name string
        method string
        path string
        body []byte
        wantStatus int
    }{
        {name:"dashboard missing channel identity", method:http.MethodGet, path:"/api/v1/channel/affiliate/dashboard", wantStatus:http.StatusBadRequest},
        {name:"commission history missing channel identity", method:http.MethodGet, path:"/api/v1/channel/affiliate/commissions", wantStatus:http.StatusBadRequest},
        {name:"withdrawal history missing channel identity", method:http.MethodGet, path:"/api/v1/channel/affiliate/withdraws", wantStatus:http.StatusBadRequest},
        {name:"affiliate enrollment malformed JSON", method:http.MethodPost, path:"/api/v1/channel/affiliate/open", body:[]byte("{"), wantStatus:http.StatusBadRequest},
        {name:"withdrawal malformed JSON", method:http.MethodPost, path:"/api/v1/channel/affiliate/withdraws", body:[]byte("{"), wantStatus:http.StatusBadRequest},
        {name:"withdrawal missing channel identity", method:http.MethodPost, path:"/api/v1/channel/affiliate/withdraws", body:[]byte(`{"request_id":"7f16f8a3-0c35-4d05-a3fc-bb39418710b1","amount":"12.00","channel":"alipay","account":"fixture"}`), wantStatus:http.StatusBadRequest},
        // These requests carry a valid channel identity, so the test proves that request-ID validation runs before OAuth-backed user provisioning.
        {name:"withdrawal missing request ID before provisioning", method:http.MethodPost, path:"/api/v1/channel/affiliate/withdraws", body:[]byte(`{"channel_user_id":"778899","amount":"12.00","channel":"alipay","account":"fixture"}`), wantStatus:http.StatusBadRequest},
        {name:"withdrawal malformed request ID before provisioning", method:http.MethodPost, path:"/api/v1/channel/affiliate/withdraws", body:[]byte(`{"channel_user_id":"778899","request_id":"not-a-uuid","amount":"12.00","channel":"alipay","account":"fixture"}`), wantStatus:http.StatusBadRequest},
        {name:"withdrawal nil UUID before provisioning", method:http.MethodPost, path:"/api/v1/channel/affiliate/withdraws", body:[]byte(`{"channel_user_id":"778899","request_id":"00000000-0000-0000-0000-000000000000","amount":"12.00","channel":"alipay","account":"fixture"}`), wantStatus:http.StatusBadRequest},
    }
    for _, tc := range cases {
        t.Run(tc.name, func(t *testing.T) {
            req, err := http.NewRequest(tc.method, server.URL+tc.path, bytes.NewReader(tc.body))
            if err != nil { t.Fatal(err) }
            if tc.method == http.MethodPost { req.Header.Set("Content-Type", "application/json") }
            resp, err := http.DefaultClient.Do(req)
            if err != nil { t.Fatal(err) }
            defer resp.Body.Close()
            if resp.StatusCode != tc.wantStatus { t.Fatalf("HTTP status=%d want=%d", resp.StatusCode, tc.wantStatus) }
            if got := resp.Header.Get("Cache-Control"); got != "no-store" { t.Fatalf("private rejection Cache-Control=%q", got) }
        })
    }
    var users, identities, withdrawals int64
    if err := db.Model(&models.User{}).Count(&users).Error; err != nil { t.Fatal(err) }
    if err := db.Model(&models.UserOAuthIdentity{}).Count(&identities).Error; err != nil { t.Fatal(err) }
    if err := db.Model(&models.AffiliateWithdrawRequest{}).Count(&withdrawals).Error; err != nil { t.Fatal(err) }
    if users != 0 || identities != 0 || withdrawals != 0 {
        t.Fatalf("early rejected requests created side effects: users=%d identities=%d withdrawals=%d", users, identities, withdrawals)
    }
}
