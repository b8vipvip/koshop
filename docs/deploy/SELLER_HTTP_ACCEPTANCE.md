# Seller HTTP polling acceptance

This is an operator-run, bounded, read-only HTTP measurement to complement the
repository's synthetic MariaDB concurrency benchmark. It is **not** an automated
production rollout or proof of release readiness. Run only against an explicitly
authorized KoShop acceptance environment with test data and an agreed load window.
Do not run it against customer accounts or an unattended production server.

## Prepare

- Independently verify the actual deployed Git SHA and matching BFF/PHP-FPM/LHC
  versions; use that SHA in the private configuration. The report labels the SHA
  as operator-declared because an HTTP timing client cannot prove deployment
  identity itself.
- Have the authorized operator provision **16 distinct, server-issued test seller
  sessions** through the normal sign-in process, with valid LHC operator mappings.
  Do not copy real customer/session data, share passwords or put cookies in chat,
  shell arguments, screenshots, Issues, or repository files.
- Create an operator-owned regular file **outside the Git checkout**, mode
  `0600`, via an approved private secret delivery method. It contains the JSON
  fields below; the session list is intentionally omitted from this example.
  Supply all 16 exact `koshop_seller_session=<test-session-id>` values. No other
  cookies or passwords are needed. Choose an HTTPS origin (HTTP only on loopback).
  Delete the private file and revoke test sessions once acceptance is complete.

```json
{
  "baseUrl": "https://authorized-staging.example.invalid",
  "sourceCommit": "replace-with-verified-full-40-character-sha",
  "sessionCookies": [],
  "iterations": 4,
  "intervalMs": 2500,
  "timeoutMs": 7000
}
```

The script rejects placeholders, shared/symlinked config, duplicated sessions,
invalid SHA, redirects, and unbounded parameters. The operator must authorize
the environment and explicitly start the measurement:

```sh
node scripts/benchmark-seller-http.mjs --execute-authorized-test --private-config /private/koshop-acceptance.json
```

It preflights the exact session bindings, then measures 8 and 16 sessions on
`GET /api/koshop-seller/messages/unread-count` and the real conversation polling
query (100 items, reception/online, poll). Each endpoint runs at most 16 active
requests at a time, with at least 2.5 seconds between round starts. The default
is four rounds per scenario; bounds are 2–12 rounds, 2.5–15 seconds spacing,
and 1–10 seconds response deadline. It stops on the first failed batch instead
of repeatedly retrying. It does not sign in, send messages, open orders, mark
conversations read, change data or perform deployment. Existing session expiry
may refresh as it does during normal authenticated polling.

The default live inbox uses a complete bounded 100-row snapshot every 2.5 s.
Expanded windows (up to 500 rows) and broad filters/search refresh their full
bounded window at most once per 10 s, not a partial 100-row merge. Separately
exercise explicit 100 → 200 → 500 expansion, a failed expansion retry, and
revocation/status changes that remove a previously visible authorized row.
The HTTP timing harness measures only the default reception/online path, not
that expanded UI or the independent 5 s unread navigation badge.

## Evidence and release decision

The output is aggregate JSON: operator-declared SHA, start time, 8/16 session
request counts, errors and successful-response P50/P95/P99 per endpoint. No
credentials, origin, response bodies, order information, conversation identifiers,
or usernames are printed. A failure, partial run or P95 > 5 seconds is nonzero
exit status. Preserve partial evidence and investigate instead of raising the
budget or shortening the poll cadence.

The timing script does **not** instrument database SQL counts, cache refreshes,
lock waits, concurrent real message/read-cursor changes, or the full UI. On the
same isolated environment, record those metrics separately for the same time
window, with server and DB version, query plan, cache/index state and source SHA.
Compare actual results to the synthetic benchmark and the mandatory release
checklist. Attach only redacted aggregate evidence to the release issue. Do not
mark the production gate complete solely based on this script or on CI's local
loopback fixtures.
