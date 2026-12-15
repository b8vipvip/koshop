# Live Helper Chat API authentication

The seller BFF and the PHP chat module must share one long, random secret.

## 1. Configure the seller BFF

Set `LHC_API_TOKEN` in `/etc/koshop/seller-bff.env`. Do not place this value in Vite variables, browser code, Git, logs, or screenshots.

Example format (use a newly generated value, not this placeholder):

```ini
LHC_API_BASE=http://127.0.0.1
LHC_API_TOKEN=<long-random-secret>
```

## 2. Configure the PHP runtime

Set the identical value as `KOSHOP_CHAT_API_TOKEN` in the active PHP runtime.

For PHP-FPM, add this line to the pool configuration used by the kefu virtual host (commonly under `/etc/php/<version>/fpm/pool.d/`):

```ini
env[KOSHOP_CHAT_API_TOKEN] = <the-same-long-random-secret>
```

For Apache mod_php, configure the equivalent server-side environment variable with the active virtual host configuration. Never expose it to the browser.

Ensure the PHP web server passes the Authorization header to PHP. With Nginx/FastCGI, the active PHP location must include:

```nginx
fastcgi_param HTTP_AUTHORIZATION $http_authorization;
```

Restart the relevant PHP-FPM or Apache service after changing its configuration.

## 3. Verify

- A request without Authorization must return HTTP 401 when the server secret is configured.
- A request with a wrong Bearer token must return HTTP 401.
- The exact matching Bearer token must be accepted.
- If the PHP runtime secret is missing or blank, the endpoint must return HTTP 503 and must not serve any chat data or mutation.

The deployment script refuses to restart the seller BFF if `LHC_API_TOKEN` is blank. The production PHP-FPM/Apache environment still needs to be verified on the host; repository CI cannot inspect that runtime configuration.
