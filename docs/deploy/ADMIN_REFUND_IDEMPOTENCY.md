# Admin refund request identity rollout

Optional `request_id` is a canonical UUID scoped to the authenticated admin and exact order, amount, refund method and remark. Repeating the same request returns the original refund record and original wallet transaction (if any); incompatible reuse is rejected. Legacy callers omitting it do not gain durable retry protection. Update the admin UI to retain one UUID for an uncertain outcome before relying on it end-to-end.

Schema: `order_refund_records.request_key` (nullable unique index `idx_order_refund_request_key`), `request_digest` and nullable `wallet_transaction_id`. Existing refund rows keep null keys and are not backfilled or replayed. Back up and validate restore in approved production-equivalent environment, verify migration on prior schema and exact SQLite/PostgreSQL tests, then check index/nullable behavior on deployed database before exposing new client behavior. Do not remove the index/columns after seeded operations without proven restoration and rollback. Actual production migration and account acceptance remain mandatory.

No migration or real financial action is performed by code review or isolated CI.

## Read-only receipt reconciliation

For an uncertain refund POST with an explicit request UUID, the existing authenticated
order-detail route supports `GET /api/v1/admin/orders/:id?refund_request_id=<uuid>`.
This returns only `data.refund_request_receipt` (the request UUID, exact order ID and
positive refund record ID) or `null`, with `Cache-Control: no-store`. The route applies
the existing order-detail authorization and uses the current authenticated admin.
A missing, foreign, deleted or not-yet-committed record is not success evidence.
A null receipt is **not** proof a POST failed: retain the original ID and retry only
the original payload if necessary. The receipt-only read does not run lazy order
updates, send callbacks or issue another refund. If a stored wallet receipt cannot
be reconciled with its ledger, the query returns an error, not success.
