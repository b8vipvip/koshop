package admin

import (
	"strconv"

	"github.com/dujiao-next/internal/http/handlers/shared"
	"github.com/dujiao-next/internal/http/response"

	"github.com/gin-gonic/gin"
)

// GetSessionAuthority reports only the current authenticated principal from
// JWTAuthMiddleware's authoritative database snapshot, never submitted claims.
func (h *Handler) GetSessionAuthority(c *gin.Context) {
	id, ok := shared.GetAdminID(c)
	if !ok {
		return
	}
	username := c.GetString("username")
	if id == 0 || username == "" {
		shared.RespondError(c, response.CodeUnauthorized, "error.token_invalid", nil)
		return
	}
	c.Header("Cache-Control", "no-store")
	response.Success(c, gin.H{"admin_id": strconv.FormatUint(uint64(id), 10), "username": username})
}
