package public

import (
	"errors"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/dujiao-next/internal/dto"
	"github.com/dujiao-next/internal/http/handlers/shared"
	"github.com/dujiao-next/internal/http/response"
	"github.com/dujiao-next/internal/service"
)

// AffiliateTrackClickRequest 推广点击记录请求
type AffiliateTrackClickRequest struct {
	AffiliateCode string `json:"affiliate_code" binding:"required"`
	VisitorKey    string `json:"visitor_key"`
	LandingPath   string `json:"landing_path"`
	Referrer      string `json:"referrer"`
}

// TrackAffiliateClick 记录推广点击
func (h *Handler) TrackAffiliateClick(c *gin.Context) {
	var req AffiliateTrackClickRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}

	if h.AffiliateService != nil {
		if err := h.AffiliateService.TrackClick(service.AffiliateTrackClickInput{
			AffiliateCode: req.AffiliateCode,
			VisitorKey:    req.VisitorKey,
			LandingPath:   req.LandingPath,
			Referrer:      req.Referrer,
			ClientIP:      c.ClientIP(),
			UserAgent:     c.GetHeader("User-Agent"),
		}); err != nil {
			shared.RespondError(c, response.CodeInternal, "error.save_failed", err)
			return
		}
	}
	response.Success(c, gin.H{"ok": true})
}

// OpenAffiliate 开通推广返利
func (h *Handler) OpenAffiliate(c *gin.Context) {
	// Opening an affiliate profile changes account state; do not cache its receipt.
	c.Header("Cache-Control", "no-store")
	uid, ok := shared.GetUserID(c)
	if !ok {
		return
	}
	if h.AffiliateService == nil {
		shared.RespondError(c, response.CodeInternal, "error.save_failed", nil)
		return
	}

	profile, err := h.AffiliateService.OpenAffiliate(uid)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrAffiliateDisabled):
			shared.RespondError(c, response.CodeBadRequest, "error.forbidden", nil)
		case errors.Is(err, service.ErrNotFound):
			shared.RespondError(c, response.CodeNotFound, "error.user_not_found", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.save_failed", err)
		}
		return
	}
	response.Success(c, dto.NewAffiliateProfileResp(profile))
}

// Storage protocol is separate from the stable scope version so legacy
// unresolved IDs can still be imported and checked. Old clients may read
// receipts but cannot create a new financial withdrawal after migration.
const affiliateWithdrawStorageProtocol = 2

// GetAffiliateDashboard 获取推广返利看板
func (h *Handler) GetAffiliateDashboard(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	uid, ok := shared.GetUserID(c)
	if !ok {
		return
	}
	if h.AffiliateService == nil {
		shared.RespondError(c, response.CodeInternal, "error.user_fetch_failed", nil)
		return
	}
	data, err := h.AffiliateService.GetUserDashboard(uid)
	if err != nil {
		shared.RespondError(c, response.CodeInternal, "error.user_fetch_failed", err)
		return
	}
	storageVersion:=0
    if data.Opened { storageVersion=affiliateWithdrawStorageProtocol }
    response.Success(c, struct{
        service.AffiliateDashboard
        WithdrawRequestAbandonSupported bool `json:"withdraw_request_abandon_supported,omitempty"`
        WithdrawRequestStorageVersion int `json:"withdraw_request_storage_version,omitempty"`
    }{data,data.Opened,storageVersion})
}

// ListAffiliateCommissions 查询我的推广佣金记录
func (h *Handler) ListAffiliateCommissions(c *gin.Context) {
	// Commission history is private financial data, like withdrawal history.
	c.Header("Cache-Control", "no-store")
	uid, ok := shared.GetUserID(c)
	if !ok {
		return
	}
	if h.AffiliateService == nil {
		shared.RespondError(c, response.CodeInternal, "error.user_fetch_failed", nil)
		return
	}
	page, pageSize := shared.ParsePagination(c)
	status := strings.TrimSpace(c.Query("status"))

	rows, total, err := h.AffiliateService.ListUserCommissions(uid, page, pageSize, status)
	if err != nil {
		shared.RespondError(c, response.CodeInternal, "error.user_fetch_failed", err)
		return
	}
	response.SuccessWithPage(c, dto.NewAffiliateCommissionRespList(rows), response.BuildPagination(page, pageSize, total))
}

// ListAffiliateWithdraws 查询我的提现申请记录
func (h *Handler) ListAffiliateWithdraws(c *gin.Context) {
	// Withdrawal history and exact receipts are private financial state.
	// Never allow browsers, service workers, or shared proxies to reuse it.
	c.Header("Cache-Control", "no-store")
	uid, ok := shared.GetUserID(c)
	if !ok {
		return
	}
	if h.AffiliateService == nil {
		shared.RespondError(c, response.CodeInternal, "error.user_fetch_failed", nil)
		return
	}
    if ids,provided:=c.Request.URL.Query()["request_id"];provided{
        c.Header("Cache-Control","no-store")
        if len(ids)!=1{shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil);return}
        receipt,err:=h.AffiliateService.GetAffiliateWithdrawReceipt(uid,ids[0])
        if err!=nil{
            if errors.Is(err,service.ErrAffiliateWithdrawRequestInvalid){shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil)}else{shared.RespondError(c,response.CodeInternal,"error.user_fetch_failed",err)}
            return
        }
        response.Success(c,gin.H{"withdraw_request_receipt":receipt})
        return
    }
	page, pageSize := shared.ParsePagination(c)
	status := strings.TrimSpace(c.Query("status"))

	rows, total, err := h.AffiliateService.ListUserWithdraws(uid, page, pageSize, status)
	if err != nil {
		shared.RespondError(c, response.CodeInternal, "error.user_fetch_failed", err)
		return
	}
	response.SuccessWithPage(c, dto.NewAffiliateWithdrawRespList(rows), response.BuildPagination(page, pageSize, total))
}

// AffiliateWithdrawApplyRequest 提现申请请求
type AffiliateWithdrawApplyRequest struct {
    RequestID string `json:"request_id,omitempty"`
    RequestStorageVersion int `json:"request_storage_version"`
    RequestScope string `json:"request_scope"`
	Amount  string `json:"amount" binding:"required"`
	Channel string `json:"channel" binding:"required"`
	Account string `json:"account" binding:"required"`
}

// ApplyAffiliateWithdraw 提交提现申请
func (h *Handler) ApplyAffiliateWithdraw(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	uid, ok := shared.GetUserID(c)
	if !ok {
		return
	}
	if h.AffiliateService == nil {
		shared.RespondError(c, response.CodeInternal, "error.save_failed", nil)
		return
	}

	var req AffiliateWithdrawApplyRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}
    // Reject obsolete browser writers before any financial mutation.
    if req.RequestStorageVersion != affiliateWithdrawStorageProtocol || strings.TrimSpace(req.RequestID) == "" || !service.AffiliateWithdrawScopeMatches(uid,req.RequestScope) {
        shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil)
        return
    }
	amount, err := service.ParseAffiliateWithdrawalAmount(req.Amount)
	if err != nil {
		shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		return
	}

    if err:=service.ValidateAffiliateWithdrawalPayoutFields(req.Channel,req.Account);err!=nil{shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil);return}

	row, err := h.AffiliateService.ApplyWithdraw(uid, service.AffiliateWithdrawApplyInput{
		Amount:  amount,
        RequestID:req.RequestID,
		Channel: req.Channel,
		Account: req.Account,
	})
	if err != nil {
		switch {
		case errors.Is(err, service.ErrAffiliateDisabled):
			shared.RespondError(c, response.CodeBadRequest, "error.forbidden", nil)
		case errors.Is(err, service.ErrAffiliateNotOpened):
			shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		case errors.Is(err,service.ErrAffiliateWithdrawRequestInvalid),errors.Is(err,service.ErrAffiliateWithdrawRequestConflict):
            shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil)
        case errors.Is(err, service.ErrAffiliateWithdrawAmountInvalid):
			shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		case errors.Is(err, service.ErrAffiliateWithdrawChannelInvalid):
			shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		case errors.Is(err, service.ErrAffiliateWithdrawInsufficient):
			shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.save_failed", err)
		}
		return
	}
	response.Success(c, dto.NewAffiliateWithdrawResp(row))
}
