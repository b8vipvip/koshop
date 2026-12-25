# Chat idempotency identity retention gate

A thirty-day age cutoff is not a reliable indication that an uncertain
send was never committed: browsers, server instances and restored data may
have different clocks. The seller and buyer send paths no longer delete
ledger rows during ordinary message submission. The existing unique key
`(chat_id, action, request_id)` remains the durable identity for replay;
there is no schema change or new scheduled cleanup from this patch.

**Do not deploy this change to production without an approved retention
and capacity plan.** Old deployments may already have removed identities;
neither this code nor a missing status result reconstructs those records.
Preserving full historical receipts temporarily also changes storage
growth and the effective retention of message metadata. Review privacy
and access controls and measure ledger size, growth, backup and restore,
query plan, lock waits and P95 under the actual authorized 8/16-session
load. Establish an approved bounded, compact identity-fence maintenance
procedure (preserving the unique identity without indefinite full receipt
content) before claiming long-running production acceptance. Do not run
a destructive cleanup as a workaround.

Use the same matched, verified buyer and seller writer versions on every
instance. Earlier writers delete aged rows across both action namespaces,
so a mixed rollout or rollback to that behavior can erase the new
durability protection. Back up and test recovery; do not automatically
restore or reconstruct previously missing attempts.

The isolated MariaDB regression ages two exact committed seller and buyer
records, executes unrelated sends in both directions, and checks both
status receipts and identical retries still correspond to exactly one
physical message each. The real authorized staging acceptance must
add skewed clocks, delayed responses, active/expired client storage,
concurrent requests, independently restarted writer instances and the
existing DB359 integrity gate. Do not infer production behavior from CI.

## Explicit bounded compaction candidate

The matching current code provides a separate, unscheduled operator-run
command. It defaults to **dry-run**; use it only against the authorized
staging or production-like environment, never an unattended production
server without an approved retention operation and verified backup.

```sh
KOSHOP_LEDGER_COMPACT_AFTER_ID=0 KOSHOP_LEDGER_COMPACT_LIMIT=100 \
  php cron.php -s site_admin -c cron/koshop_ledger_compact
```

The aggregate summary contains a next-after-ID cursor and has-more flag.
Each invocation scans at most 100 indexed rows, buffers metadata only,
checks eligible receipts one at a time with a one-MiB byte cap, and advances
past retained/blocked rows. After reaching the end, a later sweep can
restart at zero. Review blocked rows privately; do not apply to unknown or
malformed receipts. Only after explicit approval and verification, set
`KOSHOP_LEDGER_COMPACT_APPLY=1` for the same cursor/limit in an approved
maintenance window. The tool rechecks the actual receipt bytes and native
message ownership, uses an advisory lock for concurrent operator runs and
atomic compare-and-replace. It never deletes ledger rows or message/media
files, changes the request ID, hash, message pointer, or original timestamps.
The compact marker replaces only the previously validated historical
response JSON. A status lookup returns `archived` (and an exact message ID
only if presently owned); no full receipt is reconstructed, no automatic
clear/send is permitted, and a direct retry is refused. Old clients that
do not understand this status must not be used to bypass the fence.

Before enabling any scheduled compaction, independently verify the actual
MariaDB dry-run and apply behavior, protected backup restore, compatible
writer/client rollout, bounded scan and 8/16 concurrent performance, storage
growth and data policy. The command is not installed or executed against
production by this change, and an approved new-intent procedure after an
unresolved historic outcome is still a separate gate.
