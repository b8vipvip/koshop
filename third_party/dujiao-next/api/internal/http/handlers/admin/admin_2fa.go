package admin

import (
	"errors"

	"github.com/dujiao-next/internal/cache"
	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/http/handlers/shared"
	"github.com/dujiao-next/internal/http/response"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/service"

	"github.com/gin-gonic/gin"
)

// Get2FAStatus 当前管理员 2FA 状态
func (h *Handler) Get2FAStatus(c *gin.Context) {
	adminID, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	st, err := h.TOTPService.GetStatus(adminID)
	if err != nil {
		shared.RespondError(c, response.CodeInternal, "error.internal_error", err)
		return
	}
	response.Success(c, st)
}

// Setup2FA 开始绑定，返回 secret + otpauth url
func (h *Handler) Setup2FA(c *gin.Context) {
	adminID, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	version,ok:=shared.GetAuthTokenVersion(c,"admin_token_version")
	if !ok { return }
	res, err := h.TOTPService.Setup(adminID,version)
	if err != nil {
		switch {
		case errors.Is(err,service.ErrInvalidCredentials):
			shared.RespondError(c,response.CodeUnauthorized,"error.token_revoked",nil)
		case errors.Is(err, service.ErrTOTPAlreadyEnabled):
			shared.RespondError(c, response.CodeBadRequest, "error.totp_already_enabled", nil)
		case errors.Is(err, service.ErrNotFound):
			shared.RespondError(c, response.CodeNotFound, "error.user_not_found", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.internal_error", err)
		}
		return
	}
	h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FASetup, constants.AdminLoginStatusSuccess, "", nil)
	response.Success(c, res)
}

// Enable2FARequest 启用请求
type Enable2FARequest struct {
	Code string `json:"code" binding:"required"`
}

// Enable2FA 完成绑定
func (h *Handler) Enable2FA(c *gin.Context) {
	adminID, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	var req Enable2FARequest
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}
	version, ok := shared.GetAuthTokenVersion(c, "admin_token_version")
	if !ok { return }
	res, err := h.TOTPService.Enable(adminID, version, req.Code)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrInvalidCredentials):
			shared.RespondError(c, response.CodeUnauthorized, "error.token_revoked", nil)
		case errors.Is(err, service.ErrTOTPAlreadyEnabled):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FAEnabled, constants.AdminLoginStatusFailed, constants.AdminLoginFailAlreadyEnabled, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.totp_already_enabled", nil)
		case errors.Is(err, service.ErrTOTPPendingExpired):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FAEnabled, constants.AdminLoginStatusFailed, constants.AdminLoginFailPendingExpired, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.totp_pending_expired", nil)
		case errors.Is(err, service.ErrTOTPCodeInvalid):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FAEnabled, constants.AdminLoginStatusFailed, constants.AdminLoginFailInvalidTOTPCode, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.totp_code_invalid", nil)
		case errors.Is(err, service.ErrTOTPTooManyAttempts):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FAEnabled, constants.AdminLoginStatusFailed, constants.AdminLoginFailTooManyAttempts, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.totp_too_many_attempts", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.internal_error", err)
		}
		return
	}
	h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FAEnabled, constants.AdminLoginStatusSuccess, "", nil)
	response.Success(c, res)
}

// Disable2FARequest 关闭请求
type Disable2FARequest struct {
	Code         string `json:"code"`
	RecoveryCode string `json:"recovery_code"`
}

// Disable2FA 关闭 2FA
func (h *Handler) Disable2FA(c *gin.Context) {
	adminID, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	var req Disable2FARequest
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}
	if req.Code == "" && req.RecoveryCode == "" {
		shared.RespondError(c, response.CodeBadRequest, "error.totp_code_required", nil)
		return
	}
	isRecovery := req.RecoveryCode != ""
	codeArg := req.Code
	if isRecovery {
		codeArg = req.RecoveryCode
	}
	version,ok:=shared.GetAuthTokenVersion(c,"admin_token_version")
	if !ok { return }
	if err := h.TOTPService.Disable(adminID,version,codeArg,isRecovery); err != nil {
		switch {
		case errors.Is(err,service.ErrInvalidCredentials):
			shared.RespondError(c,response.CodeUnauthorized,"error.token_revoked",nil)
		case errors.Is(err, service.ErrTOTPNotEnabled):
			shared.RespondError(c, response.CodeBadRequest, "error.totp_not_enabled", nil)
		case errors.Is(err, service.ErrTOTPCodeInvalid):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FADisabled, constants.AdminLoginStatusFailed, constants.AdminLoginFailInvalidTOTPCode, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.totp_code_invalid", nil)
		case errors.Is(err, service.ErrTOTPRecoveryInvalid):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FADisabled, constants.AdminLoginStatusFailed, constants.AdminLoginFailInvalidRecoveryCode, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.recovery_code_invalid", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.internal_error", err)
		}
		return
	}
	h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEvent2FADisabled, constants.AdminLoginStatusSuccess, "", nil)
	response.Success(c, nil)
}

// RegenerateRecoveryCodesRequest 重新生成恢复码请求
type RegenerateRecoveryCodesRequest struct {
	Code string `json:"code" binding:"required"`
}

// RegenerateRecoveryCodes 重新生成恢复码
func (h *Handler) RegenerateRecoveryCodes(c *gin.Context) {
	adminID, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	var req RegenerateRecoveryCodesRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}
	version,ok:=shared.GetAuthTokenVersion(c,"admin_token_version")
	if !ok { return }
	codes, err := h.TOTPService.RegenerateRecoveryCodes(adminID,version,req.Code)
	if err != nil {
		switch {
		case errors.Is(err,service.ErrInvalidCredentials):
			shared.RespondError(c,response.CodeUnauthorized,"error.token_revoked",nil)
		case errors.Is(err, service.ErrTOTPNotEnabled):
			shared.RespondError(c, response.CodeBadRequest, "error.totp_not_enabled", nil)
		case errors.Is(err, service.ErrTOTPCodeInvalid):
			h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEventRecoveryRegenerated, constants.AdminLoginStatusFailed, constants.AdminLoginFailInvalidTOTPCode, nil)
			shared.RespondError(c, response.CodeBadRequest, "error.totp_code_invalid", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.internal_error", err)
		}
		return
	}
	h.writeAdminLoginLog(c, adminID, getAdminUsername(c), constants.AdminLoginEventRecoveryRegenerated, constants.AdminLoginStatusSuccess, "", nil)
	response.Success(c, gin.H{"recovery_codes": codes})
}

// Verify2FARequest 第二步登录请求
type Verify2FARequest struct {
	ChallengeToken string `json:"challenge_token" binding:"required"`
	Code           string `json:"code"`
	RecoveryCode   string `json:"recovery_code"`
}

// Verify2FA 完成两步登录
func (h *Handler) Verify2FA(c *gin.Context) {
	var req Verify2FARequest
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}
	if req.Code == "" && req.RecoveryCode == "" {
		shared.RespondError(c, response.CodeBadRequest, "error.totp_code_required", nil)
		return
	}
	claims, err := h.AuthService.ParseChallengeToken(req.ChallengeToken)
	if err != nil || claims == nil || claims.AdminID == 0 || claims.JTI == "" || claims.TokenVersion == nil {
		shared.RespondError(c, response.CodeUnauthorized, "error.totp_challenge_invalid", nil)
		return
	}
	ctx := c.Request.Context()
	attempt, err := cache.BeginChallengeAttempt(ctx, service.ChallengeFailKey(claims.JTI),
		service.ChallengeRevokedKey(claims.JTI), service.ChallengeMaxFailures, service.ChallengeTTL)
	if err != nil {
		shared.RespondError(c, response.CodeUnauthorized, "error.totp_challenge_invalid", nil)
		return
	}
	verifyErr := h.verifyChallengeAttempt(claims.AdminID, *claims.TokenVersion, req.Code, req.RecoveryCode)
	failCnt, finishErr := attempt.Finish(ctx, verifyErr == nil)
	if finishErr != nil {
		shared.RespondError(c, response.CodeUnauthorized, "error.totp_challenge_invalid", nil)
		return
	}
	username := ""
	if a, _ := h.AuthService.AdminRepo().GetByID(claims.AdminID); a != nil {
		username = a.Username
	}
	if verifyErr != nil {
		event := constants.AdminLoginEventLogin2FAVerify
		failReason := constants.AdminLoginFailInvalidTOTPCode
		if req.RecoveryCode != "" {
			event = constants.AdminLoginEventLoginRecoveryCode
			failReason = constants.AdminLoginFailInvalidRecoveryCode
		}
		h.writeAdminLoginLog(c, claims.AdminID, username, event, constants.AdminLoginStatusFailed, failReason, nil)
		if failCnt >= service.ChallengeMaxFailures {
			shared.RespondError(c, response.CodeUnauthorized, "error.totp_too_many_attempts", nil)
			return
		}
		switch {
		case errors.Is(verifyErr, service.ErrTOTPCodeInvalid):
			shared.RespondError(c, response.CodeUnauthorized, "error.totp_code_invalid", nil)
		case errors.Is(verifyErr, service.ErrTOTPRecoveryInvalid):
			shared.RespondError(c, response.CodeUnauthorized, "error.recovery_code_invalid", nil)
		default:
			shared.RespondError(c, response.CodeUnauthorized, "error.totp_challenge_invalid", nil)
		}
		return
	}
	loginRes, err := h.AuthService.CompleteLoginAfter2FA(claims.AdminID, *claims.TokenVersion)
	if err != nil {
		if errors.Is(err, service.ErrInvalidCredentials) || errors.Is(err, service.ErrNotFound) {
			shared.RespondError(c, response.CodeUnauthorized, "error.totp_challenge_invalid", nil)
			return
		}
		shared.RespondError(c, response.CodeInternal, "error.login_failed", err)
		return
	}
	successEvent := constants.AdminLoginEventLogin2FAVerify
	if req.RecoveryCode != "" {
		successEvent = constants.AdminLoginEventLoginRecoveryCode
	}
	h.writeAdminLoginLog(c, claims.AdminID, username, successEvent, constants.AdminLoginStatusSuccess, "", nil)
	response.Success(c, gin.H{
		"requires_totp": false,
		"token":         loginRes.Token,
		"user":          gin.H{"id": loginRes.Admin.ID, "username": loginRes.Admin.Username},
		"expires_at":    loginRes.ExpiresAt.Format("2006-01-02T15:04:05Z07:00"),
	})
}

func (h *Handler) verifyChallengeAttempt(adminID uint, tokenVersion uint64, code, recoveryCode string) error {
	if recoveryCode != "" {
		return h.TOTPService.VerifyChallengeRecoveryCode(adminID, tokenVersion, recoveryCode)
	}
	return h.TOTPService.VerifyChallengeCode(adminID, tokenVersion, code)
}

// ResetTargetAdmin2FA 超管重置某管理员 2FA
func (h *Handler) ResetTargetAdmin2FA(c *gin.Context) {
	operatorID, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	if !shared.IsSuperAdmin(c) {
		shared.RespondError(c, response.CodeForbidden, "error.forbidden", nil)
		return
	}
	targetID, err := shared.ParseParamUint(c, "id")
	if err != nil {
		shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		return
	}
    version,ok:=shared.GetAuthTokenVersion(c,"admin_token_version")
    if !ok{return}
	if err := h.TOTPService.AdminReset(operatorID,version,targetID); err != nil {
		switch {
        case errors.Is(err,service.ErrInvalidCredentials):
            shared.RespondError(c,response.CodeUnauthorized,"error.token_revoked",nil)
		case errors.Is(err, service.ErrTOTPCannotResetSelf):
			shared.RespondError(c, response.CodeBadRequest, "error.totp_cannot_reset_self", nil)
		case errors.Is(err, service.ErrNotFound):
			shared.RespondError(c, response.CodeNotFound, "error.user_not_found", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.internal_error", err)
		}
		return
	}
	target, _ := h.AuthService.AdminRepo().GetByID(targetID)
	username := ""
	if target != nil {
		username = target.Username
	}
	op := operatorID
	h.writeAdminLoginLog(c, targetID, username, constants.AdminLoginEvent2FAResetByAdmin, constants.AdminLoginStatusSuccess, "", &op)
	response.Success(c, nil)
}

// ---- 辅助 ----

func (h *Handler) writeAdminLoginLog(c *gin.Context, adminID uint, username, eventType, status, failReason string, operatorID *uint) {
	if h.AdminLoginLogRepo == nil {
		return
	}
	requestID, _ := c.Get("request_id")
	rid, _ := requestID.(string)
	log := &models.AdminLoginLog{
		AdminID:    adminID,
		Username:   username,
		EventType:  eventType,
		Status:     status,
		FailReason: failReason,
		ClientIP:   c.ClientIP(),
		UserAgent:  c.Request.UserAgent(),
		RequestID:  rid,
		OperatorID: operatorID,
	}
	_ = h.AdminLoginLogRepo.Create(log)
}

func getAdminUsername(c *gin.Context) string {
	return c.GetString("username")
}
