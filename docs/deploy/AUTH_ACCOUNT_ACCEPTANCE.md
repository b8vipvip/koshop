# Account, authorization and mail acceptance

This is a separate release gate, not a replacement for DB359, seller HTTP, media,
buyer pending-token, or backup/rollback gates in [RELEASE.md](../RELEASE.md).

## Preconditions and safe scope

- Use an explicitly authorized staging or production-like environment, only
  dedicated test accounts and a controlled mailbox. Obtain separate approval
  before modifying real production access, credentials, orders or delivery.
- Record exact source SHA, image digest, both running API instance versions,
  database dialect/version, connection limits, cache topology, time sync, and
  the actual external HTTP entrypoint. Do not use direct repository tests as a
  substitute for HTTP acceptance.
- Confirm backup restoration and rollback of the matched backend/frontend
  deployment set. Keep another authorized administrator available, and never
  test destructive actions on the real last administrator.
- Never attach passwords, authenticator seeds, recovery codes, JWTs, cookies,
  SMTP credentials, email verification codes, user identifiers or raw private
  payloads to an issue. Label accounts A/B and record redacted status, timing and
  request IDs only.

## Actual HTTP and independent API instances

Exercise the currently deployed supported browser/API clients through the
normal authorized authentication and administrator routes. Route requests via
instance A and B where the environment supports explicit routing. Do not bypass
authentication or disable protections.

1. **Account generation:** authenticate A in two browser sessions. Change a
   credential or disable a dedicated test account through the normal authorized
   flow. On both API instances, the old generation must fail immediately even if
   caches had previously contained the account. Re-enable only through approved
   admin workflow; old credentials must not regain access.
2. **Admin permissions:** grant and revoke a narrow test role on one instance;
   the other must enforce the durable new policy. Verify unrelated roles,
   protected administrator rules, rollback on failed changes, and fail-closed
   behavior when the policy database is unavailable in controlled staging.
3. **Two-factor authentication:** use test accounts to verify genuine setup,
   pending replacement, expiry and enable; rejected stale setup cannot re-enable
   after credential change. Repeated authenticator/recovery use, regeneration,
   disable, and session revocation must respect the documented credential
   generation. Confirm both registered-user and admin interfaces. Avoid
   collecting live OTP values or recovery material in logs or screenshots.
4. **OAuth identity:** with approved dedicated provider test identities only,
   confirm ownership transfers/unbinds never grant the previous account new
   access, revoke older sessions as designed, and do not cross accounts. If no
   authorized provider is available, retain this gate as unverified.
5. **Controlled mail:** reserve a verification code before delivery, verify
   cooldown and one active claim across both instances, expiry/attempt limits,
   and exact configuration isolation. Use only a dedicated test mailbox.
   Confirm positive SMTP DATA acknowledgement is not reclassified as rejection
   by a later cleanup failure. Use a controlled SMTP fixture for failure
   injection; do not deliberately interrupt a production relay. The normal
   `TestSMTPServerAuthExtensions` suite now runs a loopback SMTP server with
   certificate-verified STARTTLS and checks AUTH capability after TLS; it
   sends no mail and requires no external network. To explicitly inspect an
   authorized SMTP server's capabilities, set `TEST_SMTP_HOST` (and if needed
   `TEST_SMTP_PORT` / `TEST_SMTP_USE_STARTTLS`) for that test; this is separate
   from the controlled real-mail acceptance gate.
6. **Concurrency:** measure 8 and 16 authorized concurrent requests across both
   API instances and record durable outcomes, conflicts, DB serialization
   retries, cache revocations and HTTP status. Exercise verification
   reservations, membership rank uniqueness and stale account edits in staging
   rather than real customer data. Use sanitized synthetic fixtures for race
   tests and preserve the expected invariant (one durable winner, no stale
   privilege, at least one administrator).

## Evidence and performance

For each case record the exact SHA/instance, scenario label, expected/actual
status, durable row-count or redacted assertion, and result. Record request
counts, duration, P50/P95/P99, timeouts, SQL count, query duration, lock waits,
serialization failures, database connections and pool saturation. Measure
policy checks with realistic authorized policy cardinality and compare against
the previous accepted runtime. Investigate unexpected regressions or any
stale privilege before release; never replace fail-closed behavior with a stale
cache to meet latency targets. A passing synthetic PostgreSQL or SQLite CI
case is useful evidence about the database engine, not proof of actual
service performance.

Mark each case pass, fail, or not run. Record the separate approved production
change/rollback evidence and the verified release candidate in the central
release issue. Do not mark the release gate complete if any required scenario
is missing or failed.
