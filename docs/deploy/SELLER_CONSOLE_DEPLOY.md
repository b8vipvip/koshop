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
