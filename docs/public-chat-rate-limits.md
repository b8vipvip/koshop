# Public buyer chat rate limits

The public buyer-chat PHP endpoint uses atomic fixed-window counters stored as small files. PHP-FPM workers on the same host share the counters through `flock`; bucket filenames are SHA-256 hashes and contain no IP or session identifiers.

## Runtime configuration

Set these variables in the PHP-FPM/Apache environment used by the Live Helper Chat PHP process:

- `KOSHOP_RATE_LIMIT_DIR`: optional absolute path for the limiter directory. If omitted, the endpoint uses `third_party/live-helper-chat/var/koshop_rate_limits`.
- `KOSHOP_TRUSTED_PROXY_IPS`: comma-separated exact IPs or CIDRs for reverse proxies that are allowed to supply client-IP headers.

The limiter creates the directory with mode `0700` and bucket files with mode `0600`. The PHP-FPM user must be able to create, read, and update files in the configured directory. Prefer a persistent directory outside the web document root.

**Proxy trust is opt-in.** If `REMOTE_ADDR` is not in `KOSHOP_TRUSTED_PROXY_IPS`, both `CF-Connecting-IP` and `X-Forwarded-For` are ignored. When the direct peer is trusted, a valid `CF-Connecting-IP` is preferred; otherwise the rightmost non-trusted valid hop in `X-Forwarded-For` is used. Configure only the actual proxy peer/ranges that can reach this origin. Do not trust arbitrary client-supplied forwarded headers or broad networks that are not controlled by the deployment.

Example for a local Cloudflare Tunnel connector, only if PHP actually sees the tunnel peer as loopback:

```ini
KOSHOP_TRUSTED_PROXY_IPS=127.0.0.1,::1
KOSHOP_RATE_LIMIT_DIR=/var/lib/koshop/rate-limits
```

Use the actual `REMOTE_ADDR` observed by the PHP origin; do not copy the example blindly.

## Current limits

| Operation | IP-wide bucket | Session bucket |
| --- | ---: | ---: |
| Start a chat | 20 / 5 min | — |
| Send a message | 120 / min | 30 / min |
| Poll messages | 300 / min | 60 / min |
| Upload | 30 / hour | 10 / hour |
| Context/order lookup | 60 / 5 min | 20 / 5 min |
| Product context | 120 / 5 min | 30 / 5 min |
| Send a card | 120 / min | 30 / min |

Throttled requests return HTTP 429 and a `Retry-After` header. If the limiter directory cannot be used, the endpoint fails closed with HTTP 503 rather than silently disabling protection.

## Upload server settings

The application accepts images up to 10 MB and videos up to 50 MB, with up to 2 MB of optional thumbnail data. Configure PHP's `upload_max_filesize` to at least `50M` and `post_max_size` to at least `54M`; the endpoint rejects a declared request body larger than 54 MiB.

## Deployment boundary

This implementation is host-local. All PHP-FPM workers on one host share the counters. If the same public endpoint is served by multiple origin hosts, use a shared filesystem with reliable locking or replace this backend with Redis/a shared database before relying on the limits as a cluster-wide quota. The CI tests validate counter logic and proxy-header trust, not the production proxy address or filesystem permissions.