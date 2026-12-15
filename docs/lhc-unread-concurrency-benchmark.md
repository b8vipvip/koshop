# LHC unread query concurrency benchmark

The `LHC unread concurrency benchmark` workflow creates an isolated MariaDB 11.4 instance, seeds synthetic chat/message rows, and runs the same parameterized unread-query plan used by the seller API under four and eight concurrent PHP clients.

## Run

- It runs on pull requests that change the unread-query planner/API or benchmark files.
- It can also be started manually with `workflow_dispatch`.
- Defaults: 100,000 chats, four messages per chat, 10 query iterations per client, 500 chat markers per query. The workflow measures 4, 8, and 16 concurrent clients.

The workflow reports average, p50, p95, p99, and maximum query latency, plus query count and result-integrity checks.

## Query shape

Each synthetic chat has buyer/seller/buyer/seller messages. The seller read cursor is placed after the first buyer message, so the query must return exactly one unread buyer message for each of the 500 chats.

The isolated table uses a composite `(chat_id, user_id, id)` index to exercise the intended cursor lookup shape. The test reuses `koshopBuildUnreadQueryPlan()` and the aggregate SQL shape from the seller API.

## Scope and limitations

This is a repeatable database-query benchmark, not a full end-to-end LHC/PHP-FPM/BFF/browser benchmark. It does not prove production schema/index parity, PHP-FPM worker saturation, network latency, or real seller UI performance. Before closing issue #28, compare the production `lh_msg` indexes and repeat the test against an isolated copy of the deployed MariaDB schema with representative concurrent seller sessions.
