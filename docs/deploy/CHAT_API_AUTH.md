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

## 4. Coordinated seller and buyer session isolation acceptance

Use a backed-up staging environment, or a controlled authorized production validation window after the release gates. Keep the BFF, LHC PHP module, and seller frontend on the same verified release. Verify the PHP runtime is using the new source before exposing the buyer frontend if the release includes header-based buyer chat credentials. The deployment script builds the buyer assets first, syncs compatible LHC sources, and checks the running public OPTIONS endpoint before activating the new frontend. Defaults are the repository's public chat endpoint and storefront origin; set `KOSHOP_PUBLIC_CHAT_PREFLIGHT_URL` and `KOSHOP_PUBLIC_CHAT_PREFLIGHT_ORIGIN` explicitly for a different authorized deployment. The preflight carries **no** session/account credential. A failed preflight keeps the existing buyer frontend active and requires runtime/proxy investigation, not a query-credential fallback.

Use only test buyer conversations and authorized test seller accounts:

- In two tabs, switch the shared seller login (include two sessions of the same seller). Old views must not send, read private data or log out the newer session; a mismatch must revalidate the view. Normal same-origin writes must work through the deployed public proxy and Secure cookie.
- Seller conversation detail may show the intended conversation and allowed display data, but must not expose private buyer session material or internal order proofs. Wrong conversation identity must be rejected before order lookup; authorized registered and guest orders must remain accessible.
- With the new buyer frontend and compatible PHP endpoint, start/send/reconcile/upload using the actual storefront. Verify that authenticated chat requests do not put the private session credential in the request URL and that account authentication remains separate. Verify CORS for the configured storefront origin, successful text/media operations, and retry of a committed response without duplicate messages. Do not copy request headers, cookies, URLs with legacy credentials, or customer data into diagnostic reports.
- If an older deployed implementation may have sent private session material in responses or request URLs, the new code does not retroactively remove prior log entries or revoke existing sessions. Review access and retention of relevant logs with the authorized operator, prevent further unnecessary exposure, and plan any required session invalidation as a separately approved operational change. No actual exposure or misuse should be presumed from repository evidence alone.

Record only redacted outcomes, exact release SHA, runtime versions and pass/fail counts. The CORS preflight and hosted tests alone do not establish real seller/buyer acceptance.
