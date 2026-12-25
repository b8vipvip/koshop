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
