# Buyer pending-token protocol rollout (v2)

The current buyer storefront stores pending send tokens in one authoritative
IndexedDB transaction per chat. Old cached storefront scripts use localStorage
and can race with new tabs. The server exposes an operator-controlled admission
gate, not a deduplication heuristic or permission bypass.

## Approved staging/production rollout
1. Verify backup/rollback plan, deployed SHA and actual PHP-FPM environment.
   The existing buyer deployment preflight now requires both session and v2 protocol CORS headers before exposing the v2 frontend. Deploy a server accepting `X-Koshop-Chat-Pending-Protocol` in CORS **before**
   deploying the new frontend. Unset or `0` keeps compatibility.
2. In an approved maintenance window pause buyer writes and let in-flight
   text/card/media attempts settle. Set `KOSHOP_BUYER_PENDING_PROTOCOL_REQUIRED=2`
   in the actual LHC PHP-FPM environment. Verify that old/missing/invalid
   protocol headers return 426 before session/ORM/body processing; v2 writes
   with valid authorization remain subject to the existing normal checks.
   A malformed server configuration returns 503 for writes. Do not set the
   gate on an unapproved production server.
3. Serve the matched current frontend assets and refresh old cached pages.
   Do not ask buyers to clear browser storage. With the gate active, a legacy
   page cannot issue new send/card/upload writes. Current clients import their
   existing legacy pending tokens once, use shared durable IndexedDB state,
   and can query old committed/processing attempts. The import compares two
   snapshots of pending keys and values, refusing observed concurrent changes
   even when the number of localStorage entries is unchanged. This is not an
   atomic lock with legacy code and does not replace the v2 server write gate.
   If conflict is reported, close or refresh old pages before retrying; do not
   delete the legacy record.
4. With authorized test buyer accounts, verify old header rejection and no
   ledger/message insertion, old send-status remains available, current
   header normal text/card/media, two actual tabs under the same browser
   account, lost HTTP reply, reload/identity change and exact legacy import.
   Confirm actual browser storage restrictions fail closed (no new send).
5. Keep the gate enabled during the active v2 rollout. Do not disable it or
   downgrade to a localStorage-only client while v2 pending tokens remain
   unresolved; resolve/reconcile them first or use approved forward repair.

Start, message/history/context/order/product reads and status reconciliation
remain available when the write gate is enabled (their existing authorization
and read/binding semantics are unchanged). Do not treat synthetic CI as a
production rollout. Record the actual server gate, frontend asset version,
browser/account and results in the release evidence.

## Authenticated buyer chat identity gate

Deploy the matching LHC public API before the buyer storefront. A current
authenticated storefront verifies the exact account/chat pairing before
restoring history, querying or sending messages, and before allocating or
reconciling pending send tokens. For a restored session,
`GET context?identity_only=1` uses the expected account ID in
`X-Koshop-Expected-Buyer-Id` as a refusal check before binding and returns
only the confirmed buyer ID and `identityVerified: true`; it must not query order or product summaries.
The client coalesces concurrent checks and retains the verified scope in
memory only for the same account profile, auth token, chat credential and
live view. Never store a new token copy in chat storage. A matching new-chat
start receipt confirms `verifiedBuyerId` and can avoid the extra round trip.
The optional `expectedBuyerId` on start is a refusal check against the
verified provider identity, never an assertion of authorization.

A missing/unconfirmed profile, a mismatched account, or unavailable
verification must not fall back to guest storage or start a replacement
chat. Retain unresolved pending IDs and the previous saved session; retry
identity verification when available. Normal anonymous chat remains
supported, and successful identity verification is independent of later
order-summary availability. Mixed old-server/current-client rollout fails
closed if the required verification marker or authenticated start receipt
is absent; publish matched frontend/backend assets and follow the existing
rollback instructions. The current gate protects the storefront workflow;
it does not replace the separate server-side chat-session credential or
establish a new server-wide token authorization protocol.

## Unconfirmed attempts beyond the ledger window

A clock rollback or elapsed 30-day client retry window is not proof that
the original attempt failed. The authoritative IndexedDB token remains
available for read-only status reconciliation; no age-based pruning or
implicit replacement ID is permitted for that same content. On a blocked
retry, query the exact original request and release its token only after
a matching committed receipt. The original draft and card selection remain
when the receipt is unknown. Startup recovery uses rotating bounded batches
(up to 20 status requests), prioritizing current-window records; old records
remain eligible for later reconciliation. Do not clear browser storage to
work around an unresolved status.

The server currently has a finite ledger retention window; a missing
record after retention is not evidence of failed delivery. Authoritative
durable identity retention across arbitrarily skewed independent clocks
and a deliberate, operator-reviewed new-intent procedure are separate
remaining work. No automatic resend after an expired or unknown receipt
is introduced here.
