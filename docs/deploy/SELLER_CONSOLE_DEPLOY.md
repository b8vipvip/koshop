# sell.cn12.vip unified seller console deployment

The repository's intended Cloudflare Tunnel route is sell.cn12.vip to the local HTTP origin on US02T. Verify the actual tunnel and virtual host on the deployment host.

Use the maintained configuration [deploy/nginx/sell.cn12.vip.conf](../../deploy/nginx/sell.cn12.vip.conf), with the document root matching the seller BFF service deployment root. The default is `/var/www/koshop/apps/koshop-seller-console/dist`.

The API location must preserve the full prefix:

```nginx
location /api/koshop-seller/ {
    proxy_pass http://127.0.0.1:18100;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    # Use the maintained template's trusted local Tunnel client-IP handling.
}
```

Do not append a trailing slash or any URI to `proxy_pass`: Nginx would replace the API location prefix, while the BFF expects `/api/koshop-seller/...`. The deployed Tunnel terminates public TLS before the local HTTP origin; preserve the original Host and public HTTPS scheme for origin checks and Secure cookies. Do not accept arbitrary forwarded client IP headers from external sources.

The deployment script validates the checked-in Nginx and systemd templates before changing frontend assets. It does not prove that the active Nginx virtual host matches the template or install/reload it automatically. Verify the active configuration, proxy path, TLS scheme, and BFF deep health before real seller acceptance. Keep credentials out of browser code and diagnostic exports.

Configure the Dujiao and LHC upstream URLs to reach their final API endpoints directly. The seller BFF rejects HTTP redirects (including same-origin redirects) instead of forwarding authenticated reads or replaying request bodies to a different path. A redirect is an upstream configuration failure; fix the configured scheme, host or upstream routing before accepting real seller traffic.

For the coordinated seller/buyer/LHC security update, see [CHAT_API_AUTH.md](CHAT_API_AUTH.md) and the mandatory [release gates](../RELEASE.md).


## Seller BFF process manager

The deployment script supports both the legacy host-managed systemd service and
the container-managed production runtime:

- `KOSHOP_SELLER_BFF_RUNTIME=auto` (default) selects Compose when
  `KOSHOP_COMPOSE_FILE` (default `$REPO/runtime/compose.yml`) exists and
  defines a `seller-bff` service; otherwise it selects systemd.
- `KOSHOP_SELLER_BFF_RUNTIME=compose` requires Docker Compose and a valid
  Compose file with `seller-bff`. The script restarts only that service and
  performs the authenticated deep health check inside the container. It does
  not require Node.js on the host or install a competing systemd unit.
- `KOSHOP_SELLER_BFF_RUNTIME=systemd` explicitly selects the legacy
  `/usr/bin/node` systemd unit and host environment file.

The Compose deployment must already provide its own protected environment
files, the same LHC API token as PHP-FPM, a non-empty
`SELLER_BFF_HEALTH_TOKEN`, and the expected writable state bind mount. The
script deliberately does not rewrite Compose-managed secrets or synthesize
missing production tokens. A failed deep health check stops deployment.

For sites whose Nginx document root is outside the legacy `/var/www/koshop`
tree, set `KOSHOP_SELLER_WEB_ROOT` to the active seller SPA document root.
The deployment script backs up the existing document root before replacing
hashed assets and preserves a host-managed `.user.ini`. The default remains
`$DEPLOY_ROOT/apps/koshop-seller-console/dist`.
