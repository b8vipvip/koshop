package public

import (
	"errors"

	"github.com/dujiao-next/internal/http/handlers/shared"
	"github.com/dujiao-next/internal/http/response"
	"github.com/dujiao-next/internal/service"
	"github.com/gin-gonic/gin"
)

// AbandonPendingAffiliateWithdrawal fences an unresolved client request ID.
// It cannot cancel a real withdrawal or release reserved commission.
func (h *Handler) AbandonPendingAffiliateWithdrawal(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	uid, ok := shared.GetUserID(c)
	if !ok {
		return
	}
	if h.AffiliateService == nil {
		shared.RespondError(c, response.CodeInternal, "error.save_failed", nil)
		return
	}
	var req struct {
		RequestID string `json:"request_id" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		shared.RespondBindError(c, err)
		return
	}
	receipt, err := h.AffiliateService.AbandonPendingAffiliateWithdrawal(uid, req.RequestID)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrAffiliateWithdrawAbandonLimit):
			shared.RespondError(c, response.CodeTooManyRequests, "error.bad_request", nil)
		case errors.Is(err, service.ErrAffiliateNotOpened), errors.Is(err, service.ErrAffiliateWithdrawRequestConflict), errors.Is(err, service.ErrAffiliateWithdrawRequestInvalid):
			shared.RespondError(c, response.CodeBadRequest, "error.bad_request", nil)
		default:
			shared.RespondError(c, response.CodeInternal, "error.save_failed", err)
		}
		return
	}
	response.Success(c, gin.H{"withdraw_request_receipt": receipt})
}
