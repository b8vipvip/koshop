package admin

import (
    "errors"
    "strings"

    "github.com/dujiao-next/internal/http/handlers/shared"
    "github.com/dujiao-next/internal/http/response"
    "github.com/dujiao-next/internal/service"
    "github.com/gin-gonic/gin"
)

// The existing protected order-detail route also supports an explicit
// receipt-only GET. Do not call lazy order reconciliation on this path.
func (h *Handler) respondAdminRefundRequestReceipt(c *gin.Context, orderID uint, requestID string) {
    c.Header("Cache-Control", "no-store")
    adminID, ok := shared.GetAdminID(c)
    if !ok { return }
    if strings.TrimSpace(requestID) == "" || adminID == 0 {
        shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil)
        return
    }
    receipt,err := h.OrderRefundService.GetAdminRefundRequestReceipt(adminID,orderID,requestID)
    if err != nil {
        if errors.Is(err,service.ErrAdminRefundRequestInvalid) {
            shared.RespondError(c,response.CodeBadRequest,"error.bad_request",nil)
        }else{
            shared.RespondError(c,response.CodeInternal,"error.order_fetch_failed",err)
        }
        return
    }
    response.Success(c,gin.H{"refund_request_receipt":receipt})
}
