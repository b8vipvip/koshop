package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/dujiao-next/internal/cache"
	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/crypto"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"

	"github.com/pquerna/otp/totp"
	"github.com/redis/go-redis/v9"
)

// TOTP 相关错误
var (
	ErrTOTPAlreadyEnabled  = errors.New("totp already enabled")
	ErrTOTPNotEnabled      = errors.New("totp not enabled")
	ErrTOTPPendingExpired  = errors.New("totp pending secret expired")
	ErrTOTPCodeInvalid     = errors.New("totp code invalid")
	ErrTOTPRecoveryInvalid = errors.New("recovery code invalid or used")
	ErrTOTPTooManyAttempts = errors.New("too many failed attempts")
	ErrTOTPCannotResetSelf = errors.New("cannot reset self via super admin endpoint")
)

const (
	totpIssuerDefault     = "Dujiao-Next"
	totpPendingTTL        = 10 * time.Minute
	totpEnableMaxFailures = 5
	totpRecoveryCodeCount = 10
	totpDigits            = 6
	totpPeriod            = 30
	totpSkew              = 1
)

// TOTPService TOTP 业务服务
//
// 注：审计日志（admin_login_log）由 handler 层在调用前后写入，service 不直接持有 logRepo。
type TOTPService struct {
	cfg       *config.Config
	encKey    []byte
	adminRepo repository.AdminRepository
	redis     *redis.Client
	now       func() time.Time
}

// NewTOTPService 创建实例
func NewTOTPService(cfg *config.Config, adminRepo repository.AdminRepository, rds *redis.Client) *TOTPService {
	return &TOTPService{
		cfg:       cfg,
		encKey:    crypto.DeriveKey(cfg.App.SecretKey),
		adminRepo: adminRepo,
		redis:     rds,
		now:       time.Now,
	}
}

// Status 当前账号 2FA 状态
type Status struct {
	Enabled                bool       `json:"enabled"`
	EnabledAt              *time.Time `json:"enabled_at,omitempty"`
	RecoveryCodesRemaining int        `json:"recovery_codes_remaining"`
	RecoveryCodesTotal     int        `json:"recovery_codes_total"`
}

// GetStatus 查询状态
func (s *TOTPService) GetStatus(adminID uint) (*Status, error) {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil {
		return nil, err
	}
	if admin == nil {
		return nil, ErrNotFound
	}
	st := &Status{Enabled: admin.TOTPEnabledAt != nil, EnabledAt: admin.TOTPEnabledAt}
	if admin.RecoveryCodes != "" {
		entries, err := decodeRecoveryCodesJSON(admin.RecoveryCodes)
		if err == nil {
			st.RecoveryCodesTotal = len(entries)
			for _, e := range entries {
				if e.UsedAt == nil {
					st.RecoveryCodesRemaining++
				}
			}
		}
	}
	return st, nil
}

// SetupResult /2fa/setup 响应
type SetupResult struct {
	Secret     string    `json:"secret"`
	OtpauthURL string    `json:"otpauth_url"`
	ExpiresAt  time.Time `json:"expires_at"`
}

// Setup 生成 pending secret + otpauth URL
func (s *TOTPService) Setup(adminID uint, version uint64) (*SetupResult, error) {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil {
		return nil, err
	}
	if admin == nil {
		return nil, ErrNotFound
	}
	if admin.TokenVersion != version { return nil, ErrInvalidCredentials }
	if admin.TOTPEnabledAt != nil {
		return nil, ErrTOTPAlreadyEnabled
	}
	issuer := totpIssuerDefault
	if s.cfg != nil && strings.TrimSpace(s.cfg.App.TOTPIssuer) != "" {
		issuer = strings.TrimSpace(s.cfg.App.TOTPIssuer)
	}
	key, err := totp.Generate(totp.GenerateOpts{
		Issuer:      issuer,
		AccountName: admin.Username,
		Period:      totpPeriod,
		Digits:      totpDigits,
	})
	if err != nil {
		return nil, fmt.Errorf("generate secret: %w", err)
	}
	encSecret, err := crypto.Encrypt(s.encKey, key.Secret())
	if err != nil {
		return nil, fmt.Errorf("encrypt secret: %w", err)
	}
	expiresAt := s.now().Add(totpPendingTTL)
	changed,err:=s.adminRepo.UpdateTOTPPendingIfCurrent(adminID,version,admin.TOTPPendingSecret,admin.TOTPPendingExpiresAt,encSecret,&expiresAt)
	if err!=nil { return nil,err }
	if !changed { return nil,ErrInvalidCredentials }
	return &SetupResult{
		Secret:     key.Secret(),
		OtpauthURL: key.URL(),
		ExpiresAt:  expiresAt,
	}, nil
}

// EnableResult /2fa/enable 响应
type EnableResult struct {
	EnabledAt     time.Time `json:"enabled_at"`
	RecoveryCodes []string  `json:"recovery_codes"`
}

// Enable 校验首次 code，启用 2FA，生成恢复码
func (s *TOTPService) Enable(adminID uint, tokenVersion uint64, code string) (*EnableResult, error) {
	prepared, err := enableTOTPFor(s, totpEnableInput{
		accountID:         adminID,
		tokenVersion:      tokenVersion,
		encKey:            s.encKey,
		code:              code,
		recoveryCodeCount: totpRecoveryCodeCount,
		now:               s.now,
	})
	if err != nil {
		return nil, err
	}
	return &EnableResult{EnabledAt: prepared.enabledAt, RecoveryCodes: prepared.recoveryCodes}, nil
}

// Disable 关闭 2FA：使用 TOTP code 或恢复码二次确认
func (s *TOTPService) Disable(adminID uint, version uint64, code string, isRecoveryCode bool) error {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil {
		return err
	}
	if admin == nil {
		return ErrNotFound
	}
	if admin.TokenVersion != version { return ErrInvalidCredentials }
	if admin.TOTPEnabledAt == nil {
		return ErrTOTPNotEnabled
	}
	if isRecoveryCode {
		if err := s.consumeRecoveryCode(admin, code); err != nil {
			return err
		}
	} else {
		secret, err := crypto.Decrypt(s.encKey, admin.TOTPSecret)
		if err != nil {
			return fmt.Errorf("decrypt secret: %w", err)
		}
		if !s.verifyCode(secret, code) {
			return ErrTOTPCodeInvalid
		}
	}
	changed,err:=s.adminRepo.ClearTOTPIfCurrent(adminID,version,*admin.TOTPEnabledAt,admin.TOTPSecret)
	if err!=nil { return err }
	if !changed { return ErrInvalidCredentials }
	// 立即清除 Redis 鉴权快照，防止旧 TokenVersion 在 cache TTL 内继续放行旧 token
	_ = cache.DelAdminAuthState(context.Background(), adminID)
	return nil
}

// RegenerateRecoveryCodes 重新生成恢复码（必须当前 TOTP code，不允许用恢复码）
func (s *TOTPService) RegenerateRecoveryCodes(adminID uint, version uint64, code string) ([]string, error) {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil {
		return nil, err
	}
	if admin == nil {
		return nil, ErrNotFound
	}
	if admin.TokenVersion != version { return nil, ErrInvalidCredentials }
	if admin.TOTPEnabledAt == nil {
		return nil, ErrTOTPNotEnabled
	}
	secret, err := crypto.Decrypt(s.encKey, admin.TOTPSecret)
	if err != nil {
		return nil, fmt.Errorf("decrypt secret: %w", err)
	}
	if !s.verifyCode(secret, code) {
		return nil, ErrTOTPCodeInvalid
	}
	plaintext, codesJSON, err := s.generateRecoveryCodes(totpRecoveryCodeCount)
	if err != nil {
		return nil, err
	}
	changed, err := s.adminRepo.ReplaceRecoveryCodesIfCurrent(adminID, admin.RecoveryCodes, *admin.TOTPEnabledAt, admin.TokenVersion, codesJSON)
	if err != nil {
		return nil, err
	}
	if !changed {
		return nil, ErrTOTPCodeInvalid
	}
	return plaintext, nil
}

// VerifyChallengeCode 登录第二步：验证 TOTP code（不消耗恢复码）
func (s *TOTPService) VerifyChallengeCode(adminID uint, tokenVersion uint64, code string) error {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil {
		return err
	}
	if admin == nil {
		return ErrNotFound
	}
	if admin.TokenVersion != tokenVersion {
		return ErrInvalidCredentials
	}
	if admin.TOTPEnabledAt == nil {
		return ErrTOTPNotEnabled
	}
	secret, err := crypto.Decrypt(s.encKey, admin.TOTPSecret)
	if err != nil {
		return fmt.Errorf("decrypt secret: %w", err)
	}
	if !s.verifyCode(secret, code) {
		return ErrTOTPCodeInvalid
	}
	return nil
}

// VerifyChallengeRecoveryCode 登录第二步：用恢复码（消耗一个）
func (s *TOTPService) VerifyChallengeRecoveryCode(adminID uint, tokenVersion uint64, code string) error {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil {
		return err
	}
	if admin == nil {
		return ErrNotFound
	}
	if admin.TokenVersion != tokenVersion {
		return ErrInvalidCredentials
	}
	if admin.TOTPEnabledAt == nil {
		return ErrTOTPNotEnabled
	}
	return s.consumeRecoveryCode(admin, code)
}

// AdminReset 超管强制清空目标管理员 2FA
func (s *TOTPService) AdminReset(operatorID uint, operatorVersion uint64, targetID uint) error {
	if operatorID == targetID {
		return ErrTOTPCannotResetSelf
	}
	target, err := s.adminRepo.GetByID(targetID)
	if err != nil {
		return err
	}
	if target == nil {
		return ErrNotFound
	}
    changed,err:=s.adminRepo.ResetTOTPByAdminIfCurrent(operatorID,operatorVersion,target)
    if err!=nil{return err}
    if !changed{return ErrInvalidCredentials}
	// 直接删除缓存，强制下次请求从 DB 加载新的 TokenVersion 并失效旧 token
	_ = cache.DelAdminAuthState(context.Background(), targetID)
	return nil
}

// ---- 内部辅助 ----

func (s *TOTPService) verifyCode(secret, code string) bool {
	code = strings.TrimSpace(code)
	if code == "" {
		return false
	}
	valid, _ := totp.ValidateCustom(code, secret, s.now(), totp.ValidateOpts{
		Period: totpPeriod,
		Skew:   totpSkew,
		Digits: totpDigits,
	})
	return valid
}

func (s *TOTPService) generateRecoveryCodes(n int) (plaintext []string, codesJSON string, err error) {
	return generateRecoveryCodesPair(n)
}

func (s *TOTPService) consumeRecoveryCode(admin *models.Admin, code string) error {
	if admin == nil || admin.TOTPEnabledAt == nil {
		return ErrTOTPRecoveryInvalid
	}
	subjectID := admin.ID
	generation := *admin.TOTPEnabledAt
	version := admin.TokenVersion
	for attempt := 0; attempt < 4; attempt++ {
		js, err := matchAndConsumeRecoveryCode(admin.RecoveryCodes, code, s.now())
		if err != nil {
			return err
		}
		changed, err := s.adminRepo.ReplaceRecoveryCodesIfCurrent(subjectID, admin.RecoveryCodes, generation, version, js)
		if err != nil {
			return err
		}
		if changed {
			return nil
		}
		// Another consumer may have used a different code. Retry only within
		// the same enabled account generation and token version; a disable or
		// security reset cannot be crossed by a pending recovery request.
		admin, err = s.adminRepo.GetByID(subjectID)
		if err != nil {
			return err
		}
		if admin == nil || admin.TOTPEnabledAt == nil || !admin.TOTPEnabledAt.Equal(generation) || admin.TokenVersion != version {
			return ErrTOTPRecoveryInvalid
		}
	}
	return ErrTOTPRecoveryInvalid
}

func (s *TOTPService) loadTOTPEnableSubject(adminID uint) (totpEnableSubject, error) {
	admin, err := s.adminRepo.GetByID(adminID)
	if err != nil || admin == nil {
		return totpEnableSubject{}, err
	}
	return totpEnableSubject{
		exists:           true,
		tokenVersion:     admin.TokenVersion,
		enabledAt:        admin.TOTPEnabledAt,
		pendingSecret:    admin.TOTPPendingSecret,
		pendingExpiresAt: admin.TOTPPendingExpiresAt,
	}, nil
}

func (s *TOTPService) updateTOTPEnabledFromPrepared(adminID uint, result *totpEnableResult) error {
	changed, err := s.adminRepo.UpdateTOTPEnabledIfCurrent(adminID, result.tokenVersion, result.pendingSecret, result.pendingExpiry, result.checkedAt, result.encryptedSecret, result.enabledAt, result.recoveryCodesJSON)
	if err != nil { return err }
	if !changed { return ErrInvalidCredentials }
	return nil
}

func (s *TOTPService) clearTOTPEnableFailures(adminID uint, subject totpEnableSubject) {
    if s.redis!=nil { _=s.redis.Del(context.Background(), enrollmentAttemptKey("admin",adminID,subject)).Err() }
}

func (s *TOTPService) checkEnableFailures(adminID uint, subject totpEnableSubject) error {
    allowed,err:=reserveEnrollmentAttempt(s.redis,enrollmentAttemptKey("admin",adminID,subject),totpEnableMaxFailures,totpPendingTTL)
    if err!=nil { return err }
    if allowed { return nil }
    // A late exhausted request cannot erase a newer setup or enabled secret.
    if _,err:=s.adminRepo.UpdateTOTPPendingIfCurrent(adminID,subject.tokenVersion,subject.pendingSecret,subject.pendingExpiresAt,"",nil);err!=nil{return err}
    return ErrTOTPTooManyAttempts
}

// 辅助：在 ChallengeToken jti 维度记录失败 / 检查 / revoke
func ChallengeFailKey(jti string) string    { return "2fa:challenge:" + jti + ":fails" }
func ChallengeRevokedKey(jti string) string { return "2fa:challenge:" + jti + ":revoked" }

// ChallengeMaxFailures 公开：handler 也用
const ChallengeMaxFailures = 5

// ChallengeTTL 挑战 token TTL
const ChallengeTTL = 5 * time.Minute
