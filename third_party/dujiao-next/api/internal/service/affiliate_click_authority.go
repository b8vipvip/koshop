package service

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"
)

// A route template preserves useful route-kind analytics without order IDs,
// account paths, URL query credentials, fragments, or raw referrer paths.
func normalizeAffiliateLandingKind(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if len(raw) > 4096 {
		return "/"
	}
	u, err := url.Parse(raw)
	if err != nil || u.IsAbs() || u.Host != "" || !strings.HasPrefix(u.Path, "/") || strings.HasPrefix(u.Path, "//") {
		return "/"
	}
	path := strings.TrimSuffix(u.Path, "/")
	if path == "" {
		return "/"
	}
	switch path {
	case "/products", "/cart", "/checkout", "/pay", "/me", "/me/profile", "/me/security", "/me/orders", "/me/wallet", "/me/gift-cards", "/me/api", "/me/affiliate", "/guest/orders", "/blog", "/notice", "/about", "/terms", "/privacy", "/auth/login", "/auth/register", "/auth/forgot", "/auth/telegram/callback":
		return path
	}
	for _, route := range [][2]string{
		{"/products/", "/products/:slug"}, {"/categories/", "/categories/:slug"}, {"/blog/", "/blog/:slug"},
		{"/orders/", "/orders/:order_no"}, {"/recharge-orders/", "/recharge-orders/:recharge_no"},
		{"/guest/orders/", "/guest/orders/:order_no"}, {"/me/orders/", "/me/orders/:order_no"},
	} {
		if strings.HasPrefix(path, route[0]) {
			return route[1]
		}
	}
	return "/"
}

func normalizeAffiliateReferrerOrigin(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 8192 {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	origin := u.Scheme + "://" + u.Host
	if len(origin) > 1024 {
		return ""
	}
	return origin
}

// Metadata fields have bounded VARCHAR character counts; never truncate the
// visitor identity, since doing so could merge different users' attribution.
func boundedAffiliateClickMetadata(raw string, n int) string {
	v := strings.TrimSpace(raw)
	if !utf8.ValidString(v) {
		return ""
	}
	count := 0
	for i := range v {
		if count == n {
			return v[:i]
		}
		count++
	}
	return v
}

func normalizeAffiliateVisitorKey(raw string) (string, bool) {
	key := strings.TrimSpace(raw)
	if !utf8.ValidString(key) || utf8.RuneCountInString(key) > 128 {
		return "", false
	}
	return key, true
}

func normalizeAffiliateClickInput(input AffiliateTrackClickInput) (AffiliateTrackClickInput, bool) {
	key, valid := normalizeAffiliateVisitorKey(input.VisitorKey)
	if !valid {
		return AffiliateTrackClickInput{}, false
	}
	input.VisitorKey = key
	input.LandingPath = normalizeAffiliateLandingKind(input.LandingPath)
	input.Referrer = normalizeAffiliateReferrerOrigin(input.Referrer)
	input.ClientIP = boundedAffiliateClickMetadata(input.ClientIP, 64)
	input.UserAgent = boundedAffiliateClickMetadata(input.UserAgent, 1024)
	return input, true
}

// Serialize the sliding-window check+insert per promoter/visitor, not per
// promoter or globally. Different visitors use different locks. A digest
// collision can only cause extra serialization, never incorrect attribution.
// SQLite keeps the check/insert in one write transaction; a competing write
// can fail with a locked snapshot rather than mint a duplicate.
func lockAffiliateClickDedupe(tx *gorm.DB, profileID uint, visitorKey string) error {
	if visitorKey == "" || tx.Dialector.Name() != "postgres" {
		return nil
	}
	digest := sha256.Sum256([]byte(fmt.Sprintf("koshop-affiliate-click-v1:%d:%s", profileID, visitorKey)))
	lockID := int64(binary.BigEndian.Uint64(digest[:8]))
	return tx.Exec("SELECT pg_advisory_xact_lock(?)", lockID).Error
}
