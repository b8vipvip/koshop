# Admin refund request identity rollout

Optional `request_id` is a canonical UUID scoped to the authenticated admin and exact order, amount, refund method and remark. Repeating the same request returns the original refund record and original wallet transaction (if any); incompatible reuse is rejected. Legacy callers omitting it do not gain durable retry protection. Update the admin UI to retain one UUID for an uncertain outcome before relying on it end-to-end.

Schema: `order_refund_records.request_key` (nullable unique index `idx_order_refund_request_key`), `request_digest` and nullable `wallet_transaction_id`. Existing refund rows keep null keys and are not backfilled or replayed. Back up and validate restore in approved production-equivalent environment, verify migration on prior schema and exact SQLite/PostgreSQL tests, then check index/nullable behavior on deployed database before exposing new client behavior. Do not remove the index/columns after seeded operations without proven restoration and rollback. Actual production migration and account acceptance remain mandatory.

No migration or real financial action is performed by code review or isolated CI.
