package channel

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/dujiao-next/internal/http/handlers/shared"
	"github.com/dujiao-next/internal/http/response"
	"github.com/dujiao-next/internal/logger"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/service"

	"github.com/gin-gonic/gin"
)

type channelAffiliateTrackClickRequest struct {
	ChannelUserID  string `json:"channel_user_id,omitempty"`
	TelegramUserID string `json:"telegram_user_id,omitempty"`
	AffiliateCode  string `json:"affiliate_code" binding:"required"`
	VisitorKey     string `json:"visitor_key,omitempty"`
	LandingPath    string `json:"landing_path,omitempty"`
	Referrer       string `json:"referrer,omitempty"`
}

type channelAffiliateApplyWithdrawRequest struct {
    RequestID string `json:"request_id,omitempty"`
	ChannelUserID  string `json:"channel_user_id,omitempty"`
	TelegramUserID string `json:"telegram_user_id,omitempty"`
	Amount         string `json:"amount" binding:"required"`
	Channel        string `json:"channel" binding:"required"`
	Account        string `json:"account" binding:"required"`
}

// OpenAffiliate POST /api/v1/channel/affiliate/open
func (h *Handler) OpenAffiliate(c *gin.Context) {
	// Channel enrollment changes account state; never cache its response.
	c.Header("Cache-Control", "no-store")
	if h.AffiliateService == nil {
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "internal_error", "error.internal_error", nil)
		return
	}

	var req telegramIdentityRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		respondChannelBindError(c, err)
		return
	}

	input := buildTelegramChannelIdentityInput(req)
	if strings.TrimSpace(input.ChannelUserID) == "" {
		respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "validation_error", "error.bad_request", nil)
		return
	}

	credentialValue,_:=c.Get(service.ChannelCredentialContextKey)
    credential,_:=credentialValue.(*service.ChannelCredentialProof)
    if err:=h.ChannelClientService.ValidateChannelCredential(credential);err!=nil{respondChannelMutationAuthorityError(c,err);return}
    subject,identity,err:=h.provisionTelegramChannelUser(input)
	if err != nil {
		logger.Errorw("channel_affiliate_open_resolve_user", "channel_user_id", input.ChannelUserID, "error", err)
		respondChannelIdentityServiceError(c, err)
		return
	}

	userID:=subject.ID
    profile,err:=h.AffiliateService.OpenChannelAffiliate(userID,service.NewChannelMutationScope(credential,subject,identity))
	if err != nil {
		switch {
        case errors.Is(err,service.ErrChannelMutationAuthority):respondChannelMutationAuthorityError(c,err)
        case errors.Is(err, service.ErrAffiliateDisabled):
			respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_disabled", "error.forbidden", nil)
		case errors.Is(err, service.ErrNotFound):
			respondChannelError(c, http.StatusNotFound, response.CodeNotFound, "user_not_found", "error.user_not_found", nil)
		case errors.Is(err, service.ErrUserDisabled):
			respondChannelError(c, http.StatusUnauthorized, response.CodeUnauthorized, "user_disabled", "error.user_disabled", nil)
		default:
			logger.Errorw("channel_affiliate_open_failed", "user_id", userID, "error", err)
			respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_open_failed", "error.save_failed", err)
		}
		return
	}

	if err:=h.ChannelClientService.ValidateChannelCredential(credential);err!=nil{respondChannelMutationAuthorityError(c,err);return}
    if !h.ensureChannelOwner(c,subject,identity){return}
    respondChannelSuccess(c, buildChannelAffiliateProfileResponse(profile))
}

// TrackAffiliateClick POST /api/v1/channel/affiliate/click
func (h *Handler) TrackAffiliateClick(c *gin.Context) {
	if h.AffiliateService == nil {
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "internal_error", "error.internal_error", nil)
		return
	}

	var req channelAffiliateTrackClickRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		respondChannelBindError(c, err)
		return
	}

	channelUserID := channelUserIDValue(req.ChannelUserID, req.TelegramUserID)
	if channelUserID == "" {
		respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "validation_error", "error.bad_request", nil)
		return
	}

	visitorKey := strings.TrimSpace(req.VisitorKey)
	if visitorKey == "" {
		visitorKey = channelUserID
	}

	if err := h.AffiliateService.TrackClick(service.AffiliateTrackClickInput{
		AffiliateCode: req.AffiliateCode,
		VisitorKey:    visitorKey,
		LandingPath:   strings.TrimSpace(req.LandingPath),
		Referrer:      strings.TrimSpace(req.Referrer),
		ClientIP:      c.ClientIP(),
		UserAgent:     c.GetHeader("User-Agent"),
	}); err != nil {
		logger.Errorw("channel_affiliate_track_click_failed", "channel_user_id", channelUserID, "affiliate_code", req.AffiliateCode, "error", err)
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_track_click_failed", "error.save_failed", err)
		return
	}

	respondChannelSuccess(c, gin.H{"ok": true})
}

// GetAffiliateDashboard GET /api/v1/channel/affiliate/dashboard
func (h *Handler) GetAffiliateDashboard(c *gin.Context) {
	// Dashboard includes private balances and payout capabilities.
	c.Header("Cache-Control", "no-store")
	if h.AffiliateService == nil {
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "internal_error", "error.internal_error", nil)
		return
	}

	subject,identity,channelUserID,ok:=h.resolveChannelAffiliateOwner(c)
	if !ok {
		return
	}
	userID:=subject.ID

	dashboard, err := h.AffiliateService.GetUserDashboard(userID)
	if err != nil {
		logger.Errorw("channel_affiliate_dashboard_failed", "user_id", userID, "channel_user_id", channelUserID, "error", err)
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_dashboard_failed", "error.user_fetch_failed", err)
		return
	}
	setting := service.AffiliateDefaultSetting()
	if h.SettingService != nil {
		loadedSetting, settingErr := h.SettingService.GetAffiliateSetting()
		if settingErr != nil {
			logger.Errorw("channel_affiliate_dashboard_setting_failed", "user_id", userID, "channel_user_id", channelUserID, "error", settingErr)
			respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_dashboard_failed", "error.user_fetch_failed", settingErr)
			return
		}
		setting = loadedSetting
	}

	if !h.ensureChannelOwner(c,subject,identity){return}
	respondChannelSuccess(c, gin.H{
		"opened":               dashboard.Opened,
		"affiliate_code":       dashboard.AffiliateCode,
		"promotion_path":       dashboard.PromotionPath,
		"click_count":          dashboard.ClickCount,
		"valid_order_count":    dashboard.ValidOrderCount,
		"conversion_rate":      dashboard.ConversionRate,
		"pending_commission":   dashboard.PendingCommission,
		"available_commission": dashboard.AvailableCommission,
		"withdrawn_commission": dashboard.WithdrawnCommission,
		"min_withdraw_amount":  setting.MinWithdrawAmount,
		"withdraw_channels":    setting.WithdrawChannels,
	})
}

// ListAffiliateCommissions GET /api/v1/channel/affiliate/commissions
func (h *Handler) ListAffiliateCommissions(c *gin.Context) {
	// Commission history is private financial information.
	c.Header("Cache-Control", "no-store")
	if h.AffiliateService == nil {
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "internal_error", "error.internal_error", nil)
		return
	}

	subject,identity,channelUserID,ok:=h.resolveChannelAffiliateOwner(c)
	if !ok {
		return
	}
	userID:=subject.ID

	page, pageSize := shared.ParsePagination(c)
	status := strings.TrimSpace(c.Query("status"))

	rows, total, err := h.AffiliateService.ListUserCommissions(userID, page, pageSize, status)
	if err != nil {
		logger.Errorw("channel_affiliate_commissions_failed", "user_id", userID, "channel_user_id", channelUserID, "error", err)
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_commissions_failed", "error.user_fetch_failed", err)
		return
	}

	items := make([]gin.H, 0, len(rows))
	for _, row := range rows {
		items = append(items, gin.H{
			"id":                   row.ID,
			"affiliate_profile_id": row.AffiliateProfileID,
			"order_id":             row.OrderID,
			"order_no":             strings.TrimSpace(row.Order.OrderNo),
			"order_item_id":        channelAffiliateUintValue(row.OrderItemID),
			"commission_type":      row.CommissionType,
			"base_amount":          row.BaseAmount,
			"rate_percent":         row.RatePercent,
			"commission_amount":    row.CommissionAmount,
			"status":               row.Status,
			"confirm_at":           channelAffiliateTimeValue(row.ConfirmAt),
			"available_at":         channelAffiliateTimeValue(row.AvailableAt),
			"withdraw_request_id":  channelAffiliateUintValue(row.WithdrawRequestID),
			"invalid_reason":       row.InvalidReason,
			"created_at":           row.CreatedAt,
			"updated_at":           row.UpdatedAt,
		})
	}

	if !h.ensureChannelOwner(c,subject,identity){return}
	respondChannelSuccess(c, gin.H{
		"items":       items,
		"page":        page,
		"page_size":   pageSize,
		"total":       total,
		"total_pages": (total + int64(pageSize) - 1) / int64(pageSize),
	})
}

// ListAffiliateWithdraws GET /api/v1/channel/affiliate/withdraws
func (h *Handler) ListAffiliateWithdraws(c *gin.Context) {
	// Withdrawal history contains payout details and review state.
	c.Header("Cache-Control", "no-store")
	if h.AffiliateService == nil {
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "internal_error", "error.internal_error", nil)
		return
	}

	subject,identity,channelUserID,ok:=h.resolveChannelAffiliateOwner(c)
	if !ok {
		return
	}
	userID:=subject.ID

	page, pageSize := shared.ParsePagination(c)
	status := strings.TrimSpace(c.Query("status"))

	rows, total, err := h.AffiliateService.ListUserWithdraws(userID, page, pageSize, status)
	if err != nil {
		logger.Errorw("channel_affiliate_withdraws_failed", "user_id", userID, "channel_user_id", channelUserID, "error", err)
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_withdraws_failed", "error.user_fetch_failed", err)
		return
	}

	items := make([]gin.H, 0, len(rows))
	for _, row := range rows {
		items = append(items, gin.H{
			"id":                   row.ID,
			"affiliate_profile_id": row.AffiliateProfileID,
			"amount":               row.Amount,
			"channel":              row.Channel,
			"account":              row.Account,
			"status":               row.Status,
			"reject_reason":        row.RejectReason,
			"processed_by":         channelAffiliateUintValue(row.ProcessedBy),
			"processed_at":         channelAffiliateTimeValue(row.ProcessedAt),
			"created_at":           row.CreatedAt,
			"updated_at":           row.UpdatedAt,
		})
	}

	if !h.ensureChannelOwner(c,subject,identity){return}
	respondChannelSuccess(c, gin.H{
		"items":       items,
		"page":        page,
		"page_size":   pageSize,
		"total":       total,
		"total_pages": (total + int64(pageSize) - 1) / int64(pageSize),
	})
}

// ApplyAffiliateWithdraw POST /api/v1/channel/affiliate/withdraws
func (h *Handler) ApplyAffiliateWithdraw(c *gin.Context) {
	// A submission or replay receipt must not be stored by any cache.
	c.Header("Cache-Control", "no-store")
	if h.AffiliateService == nil {
		respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "internal_error", "error.internal_error", nil)
		return
	}

	var req channelAffiliateApplyWithdrawRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		respondChannelBindError(c, err)
		return
	}

	channelUserID := channelUserIDValue(req.ChannelUserID, req.TelegramUserID)
	if channelUserID == "" {
		respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "validation_error", "error.bad_request", nil)
		return
	}

	// Channel withdrawal writes must use the v2 request identity contract.
	// Never fall back to the legacy unkeyed reservation path.
	if strings.TrimSpace(req.RequestID) == "" || service.ValidateAffiliateWithdrawRequestID(req.RequestID) != nil {
		respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_withdraw_request_invalid", "error.bad_request", nil)
		return
	}

	amount, err := service.ParseAffiliateWithdrawalAmount(req.Amount)
	if err != nil {
		respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_withdraw_amount_invalid", "error.bad_request", nil)
		return
	}

    if err:=service.ValidateAffiliateWithdrawalPayoutFields(req.Channel,req.Account);err!=nil{respondChannelError(c,http.StatusBadRequest,response.CodeBadRequest,"affiliate_withdraw_channel_invalid","error.bad_request",nil);return}

	credentialValue,_:=c.Get(service.ChannelCredentialContextKey)
    credential,_:=credentialValue.(*service.ChannelCredentialProof)
    if err:=h.ChannelClientService.ValidateChannelCredential(credential);err!=nil{respondChannelMutationAuthorityError(c,err);return}
    subject,identity,err:=h.provisionTelegramChannelUser(service.TelegramChannelIdentityInput{ChannelUserID:channelUserID})
	if err != nil {
		logger.Errorw("channel_affiliate_apply_withdraw_resolve_user", "channel_user_id", channelUserID, "error", err)
		respondChannelIdentityServiceError(c, err)
		return
	}

	userID:=subject.ID
    scope:=service.NewChannelMutationScope(credential,subject,identity)
    row, err := h.AffiliateService.ApplyChannelWithdraw(userID, service.AffiliateWithdrawApplyInput{
		Amount:  amount,
        RequestID:req.RequestID,
		Channel: strings.TrimSpace(req.Channel),
		Account: strings.TrimSpace(req.Account),
    },scope)
	if err != nil {
		switch {
        case errors.Is(err,service.ErrChannelMutationAuthority):
            respondChannelMutationAuthorityError(c,err)
        case errors.Is(err, service.ErrAffiliateDisabled):
			respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_disabled", "error.forbidden", nil)
		case errors.Is(err, service.ErrAffiliateNotOpened):
			respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_not_opened", "error.bad_request", nil)
		case errors.Is(err,service.ErrAffiliateWithdrawRequestInvalid):
            respondChannelError(c,http.StatusBadRequest,response.CodeBadRequest,"affiliate_withdraw_request_invalid","error.bad_request",nil)
        case errors.Is(err,service.ErrAffiliateWithdrawRequestConflict):
            respondChannelError(c,http.StatusBadRequest,response.CodeBadRequest,"affiliate_withdraw_request_conflict","error.bad_request",nil)
        case errors.Is(err, service.ErrAffiliateWithdrawAmountInvalid):
			respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_withdraw_amount_invalid", "error.bad_request", nil)
		case errors.Is(err, service.ErrAffiliateWithdrawChannelInvalid):
			respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_withdraw_channel_invalid", "error.bad_request", nil)
		case errors.Is(err, service.ErrAffiliateWithdrawInsufficient):
			respondChannelError(c, http.StatusBadRequest, response.CodeBadRequest, "affiliate_withdraw_insufficient", "error.bad_request", nil)
		default:
			logger.Errorw("channel_affiliate_apply_withdraw_failed", "user_id", userID, "channel_user_id", channelUserID, "error", err)
			respondChannelError(c, http.StatusInternalServerError, response.CodeInternal, "affiliate_withdraw_apply_failed", "error.save_failed", err)
		}
		return
	}

	if err:=h.ChannelClientService.ValidateChannelCredential(credential);err!=nil{respondChannelMutationAuthorityError(c,err);return}
    if !h.ensureChannelOwner(c,subject,identity){return}
    respondChannelSuccess(c, gin.H{
		"id":                   row.ID,
        "request_id":row.RequestID,
        "request_replay":row.RequestReplay,
		"affiliate_profile_id": row.AffiliateProfileID,
		"amount":               row.Amount,
		"channel":              row.Channel,
		"account":              row.Account,
		"status":               row.Status,
		"reject_reason":        row.RejectReason,
		"processed_by":         channelAffiliateUintValue(row.ProcessedBy),
		"processed_at":         channelAffiliateTimeValue(row.ProcessedAt),
		"created_at":           row.CreatedAt,
		"updated_at":           row.UpdatedAt,
	})
}

func (h *Handler) resolveChannelAffiliateOwner(c *gin.Context)(*models.User,*models.UserOAuthIdentity,string,bool){
    channelUserID:=channelUserIDFromQuery(c)
    if channelUserID==""{respondChannelError(c,http.StatusBadRequest,response.CodeBadRequest,"validation_error","error.bad_request",nil);return nil,nil,"",false}
    user,identity,err:=h.provisionTelegramChannelUser(service.TelegramChannelIdentityInput{ChannelUserID:channelUserID})
    if err!=nil{respondChannelIdentityServiceError(c,err);return nil,nil,channelUserID,false}
    return user,identity,channelUserID,true
}

func buildChannelAffiliateProfileResponse(profile *models.AffiliateProfile) gin.H {
	if profile == nil {
		return gin.H{}
	}
	return gin.H{
		"id":         profile.ID,
		"user_id":    profile.UserID,
		"code":       profile.AffiliateCode,
		"status":     profile.Status,
		"created_at": profile.CreatedAt,
		"updated_at": profile.UpdatedAt,
	}
}

func channelAffiliateUintValue(value *uint) uint {
	if value == nil {
		return 0
	}
	return *value
}

func channelAffiliateTimeValue(value *time.Time) string {
	if value == nil {
		return ""
	}
	return value.Format(time.RFC3339)
}
