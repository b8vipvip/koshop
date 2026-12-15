# Verify the seller BFF to LHC API token

The seller BFF now exposes a safe deep health check that confirms the token configured in Node is accepted by the PHP LHC API. It returns booleans and status only; it never returns either token value or internal service URLs.

## Configuration

- Seller BFF environment: `LHC_API_BASE` and `LHC_API_TOKEN`.
- PHP-FPM/Apache environment: `KOSHOP_CHAT_API_TOKEN`.

The two token values must match exactly.

## Verify after deployment

1. Sign in to the seller console.
2. Request `GET /api/koshop-seller/health?deep=1` with the seller session cookie.
3. Confirm the response has `ok: true` and `integrations.lhc.authenticated: true`.

Interpretation:
- HTTP 200: PHP endpoint is reachable and accepted the BFF token.
- HTTP 401: the seller console session is missing or expired.
- HTTP 503 with `authenticated: false`: PHP rejected the token or one side is not configured.
- HTTP 504: the PHP endpoint did not respond before the configured timeout.

The ordinary `GET /api/koshop-seller/health` remains a shallow configuration check and does not make an upstream request.

This verifies configuration at request time. It does not prove that every PHP-FPM worker has reloaded environment changes; after changing PHP-FPM environment values, reload/restart the relevant service and repeat the deep check.
