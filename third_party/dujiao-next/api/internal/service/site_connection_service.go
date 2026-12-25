package service

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/crypto"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/dujiao-next/internal/upstream"

	"github.com/shopspring/decimal"
)

var (
	ErrConnectionNotFound = errors.New("site connection not found")
	ErrConnectionInvalid  = errors.New("site connection is invalid")
	ErrConnectionChanged = errors.New("site connection changed concurrently")
)

// SiteConnectionService 对接连接服务
type SiteConnectionService struct {
	connRepo   repository.SiteConnectionRepository
	encryptKey []byte
	uploadsDir string
}

// NewSiteConnectionService 创建连接服务
func NewSiteConnectionService(connRepo repository.SiteConnectionRepository, appSecretKey, uploadsDir string) *SiteConnectionService {
	return &SiteConnectionService{
		connRepo:   connRepo,
		encryptKey: crypto.DeriveKey(appSecretKey),
		uploadsDir: uploadsDir,
	}
}

// CreateConnectionInput 创建连接输入
type CreateConnectionInput struct {
	Name               string  `json:"name"`
	BaseURL            string  `json:"base_url"`
	ApiKey             string  `json:"api_key"`
	ApiSecret          string  `json:"api_secret"`
	Protocol           string  `json:"protocol"`
	CallbackURL        string  `json:"callback_url"`
	RetryMax           int     `json:"retry_max"`
	RetryIntervals     string  `json:"retry_intervals"`
	ExchangeRate       float64 `json:"exchange_rate"`
	PriceMarkupPercent float64 `json:"price_markup_percent"`
	PriceRoundingMode  string  `json:"price_rounding_mode"`
	AutoSyncPrice      bool    `json:"auto_sync_price"`
}

// Empty callback selects the existing polling fallback. Any advertised
// callback must satisfy the upstream receiving site's HTTPS policy.
func validateConnectionCallbackURL(raw string)error{
    if strings.TrimSpace(raw)==""{return nil}
    if _,err:=upstream.PublicCallbackTarget(strings.TrimSpace(raw));err!=nil{return ErrConnectionInvalid}
    return nil
}

// Create 创建连接
func (s *SiteConnectionService) Create(input CreateConnectionInput) (*models.SiteConnection, error) {
	if strings.TrimSpace(input.Name) == "" || strings.TrimSpace(input.BaseURL) == "" {
		return nil, ErrConnectionInvalid
	}
	if strings.TrimSpace(input.ApiKey) == "" || strings.TrimSpace(input.ApiSecret) == "" {
		return nil, ErrConnectionInvalid
	}

    if err:=validateConnectionCallbackURL(input.CallbackURL);err!=nil{return nil,err}
	protocol := strings.TrimSpace(input.Protocol)
	if protocol == "" {
		protocol = constants.ConnectionProtocolDujiaoNext
	}

	encryptedSecret, err := crypto.Encrypt(s.encryptKey, input.ApiSecret)
	if err != nil {
		return nil, err
	}

	retryMax := input.RetryMax
	if retryMax <= 0 {
		retryMax = 5
	}
	retryIntervals := strings.TrimSpace(input.RetryIntervals)
	if retryIntervals == "" {
		retryIntervals = "[30,60,300]"
	}

	roundingMode := strings.TrimSpace(input.PriceRoundingMode)
	if roundingMode == "" {
		roundingMode = "none"
	}

	conn := &models.SiteConnection{
		Name:               strings.TrimSpace(input.Name),
		BaseURL:            strings.TrimRight(strings.TrimSpace(input.BaseURL), "/"),
		ApiKey:             strings.TrimSpace(input.ApiKey),
		ApiSecret:          encryptedSecret,
		Protocol:           protocol,
		CallbackURL:        strings.TrimSpace(input.CallbackURL),
		Status:             constants.ConnectionStatusPending,
		RetryMax:           retryMax,
		RetryIntervals:     retryIntervals,
		ExchangeRate:       s.normalizeExchangeRate(input.ExchangeRate),
		PriceMarkupPercent: decimal.NewFromFloat(input.PriceMarkupPercent),
		PriceRoundingMode:  roundingMode,
		AutoSyncPrice:      input.AutoSyncPrice,
	}

	if err := s.connRepo.Create(conn); err != nil {
		return nil, err
	}
	return conn, nil
}

// UpdateConnectionInput 更新连接输入
type UpdateConnectionInput struct {
	Name               string   `json:"name"`
	BaseURL            string   `json:"base_url"`
	ApiKey             string   `json:"api_key"`
	ApiSecret          string   `json:"api_secret"` // 为空则不更新
	Protocol           string   `json:"protocol"`
	CallbackURL        *string  `json:"callback_url"` // nil preserves; explicit empty clears and uses polling
	RetryMax           int      `json:"retry_max"`
	RetryIntervals     string   `json:"retry_intervals"`
	ExchangeRate       *float64 `json:"exchange_rate"`
	PriceMarkupPercent *float64 `json:"price_markup_percent"` // 指针类型，区分 0 和未传
	PriceRoundingMode  *string  `json:"price_rounding_mode"`
	AutoSyncPrice      *bool    `json:"auto_sync_price"`
}

// Update 更新连接
func (s *SiteConnectionService) Update(id uint, input UpdateConnectionInput) (*models.SiteConnection, error) {
	conn, err := s.connRepo.GetByID(id)
	if err != nil {
		return nil, err
	}
	if conn == nil {
		return nil, ErrConnectionNotFound
	}

    before:=*conn
	if strings.TrimSpace(input.Name) != "" {
		conn.Name = strings.TrimSpace(input.Name)
	}
	if strings.TrimSpace(input.BaseURL) != "" {
		conn.BaseURL = strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	}
	if strings.TrimSpace(input.ApiKey) != "" {
		conn.ApiKey = strings.TrimSpace(input.ApiKey)
	}
	if strings.TrimSpace(input.ApiSecret) != "" {
		encrypted, err := crypto.Encrypt(s.encryptKey, input.ApiSecret)
		if err != nil {
			return nil, err
		}
		conn.ApiSecret = encrypted
	}
	if strings.TrimSpace(input.Protocol) != "" {
		conn.Protocol = strings.TrimSpace(input.Protocol)
	}
	if input.CallbackURL != nil {
        if err:=validateConnectionCallbackURL(*input.CallbackURL);err!=nil{return nil,err}
		conn.CallbackURL = strings.TrimSpace(*input.CallbackURL)
	}
	if input.RetryMax > 0 {
		conn.RetryMax = input.RetryMax
	}
	if strings.TrimSpace(input.RetryIntervals) != "" {
		conn.RetryIntervals = strings.TrimSpace(input.RetryIntervals)
	}
	if input.ExchangeRate != nil {
		conn.ExchangeRate = s.normalizeExchangeRate(*input.ExchangeRate)
	}
	if input.PriceMarkupPercent != nil {
		conn.PriceMarkupPercent = decimal.NewFromFloat(*input.PriceMarkupPercent)
	}
	if input.PriceRoundingMode != nil {
		mode := strings.TrimSpace(*input.PriceRoundingMode)
		if mode == "" {
			mode = "none"
		}
		conn.PriceRoundingMode = mode
	}
	if input.AutoSyncPrice != nil {
		conn.AutoSyncPrice = *input.AutoSyncPrice
	}

    changed,err:=s.connRepo.UpdateIfCurrent(&before,conn)
    if err!=nil{return nil,err}
    if !changed{return nil,ErrConnectionChanged}
    // Reload the actual committed status/telemetry instead of returning
    // the obsolete form when endpoint credentials changed.
    saved,err:=s.GetByID(id)
    if err!=nil{return nil,err}
    if saved==nil{return nil,ErrConnectionChanged}
    return saved,nil
}

// Delete 删除连接
func (s *SiteConnectionService) Delete(id uint) error {
	conn, err := s.connRepo.GetByID(id)
	if err != nil {
		return err
	}
	if conn == nil {
		return ErrConnectionNotFound
	}
	return s.connRepo.Delete(id)
}

// GetByID 获取连接
func (s *SiteConnectionService) GetByID(id uint) (*models.SiteConnection, error) {
	return s.connRepo.GetByID(id)
}

// List 列表查询
func (s *SiteConnectionService) List(filter repository.SiteConnectionListFilter) ([]models.SiteConnection, int64, error) {
	return s.connRepo.List(filter)
}

// SetStatus 设置连接状态
func (s *SiteConnectionService) SetStatus(id uint, status string) error {
    switch status{case constants.ConnectionStatusPending,constants.ConnectionStatusActive,constants.ConnectionStatusDisabled:default:return ErrConnectionInvalid}
	conn, err := s.connRepo.GetByID(id)
	if err != nil {
		return err
	}
	if conn == nil {
		return ErrConnectionNotFound
	}
    before:=*conn
	conn.Status = status
    changed,err:=s.connRepo.UpdateIfCurrent(&before,conn)
    if err!=nil{return err}
    if !changed{return ErrConnectionChanged}
    return nil
}

// Ping 测试连接
func (s *SiteConnectionService) Ping(id uint) (*upstream.PingResult, error) {
	conn, err := s.connRepo.GetByID(id)
	if err != nil {
		return nil, err
	}
	if conn == nil {
		return nil, ErrConnectionNotFound
	}

	// 解密 secret
	decrypted, err := s.decryptSecret(conn)
	if err != nil {
		return nil, err
	}

	adapter, err := upstream.NewAdapter(&models.SiteConnection{
		BaseURL:   conn.BaseURL,
		ApiKey:    conn.ApiKey,
		ApiSecret: decrypted,
		Protocol:  conn.Protocol,
	}, s.uploadsDir)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

    startedAt:=time.Now()
	result, pingErr := adapter.Ping(ctx)
    changed,err:=s.connRepo.RecordPingIfCurrent(conn,startedAt,pingErr==nil)
    if err!=nil{return nil,err}
    if !changed{return nil,ErrConnectionChanged}

	if pingErr != nil {
		return nil, pingErr
	}
	return result, nil
}

// GetAdapter 获取连接的适配器（解密 secret 后构建）
func (s *SiteConnectionService) GetAdapter(conn *models.SiteConnection) (upstream.Adapter, error) {
	decrypted, err := s.decryptSecret(conn)
	if err != nil {
		return nil, err
	}

	return upstream.NewAdapter(&models.SiteConnection{
		BaseURL:   conn.BaseURL,
		ApiKey:    conn.ApiKey,
		ApiSecret: decrypted,
		Protocol:  conn.Protocol,
	}, s.uploadsDir)
}

func (s *SiteConnectionService) decryptSecret(conn *models.SiteConnection) (string, error) {
	return crypto.Decrypt(s.encryptKey, conn.ApiSecret)
}

// DecryptSecret 解密加密后的 api_secret（公开方法，用于回调签名验证）
func (s *SiteConnectionService) DecryptSecret(encrypted string) (string, error) {
	return crypto.Decrypt(s.encryptKey, encrypted)
}

// normalizeExchangeRate 规范化汇率值，<=0 时返回 1
func (s *SiteConnectionService) normalizeExchangeRate(rate float64) decimal.Decimal {
	if rate <= 0 {
		return decimal.NewFromInt(1)
	}
	return decimal.NewFromFloat(rate)
}
