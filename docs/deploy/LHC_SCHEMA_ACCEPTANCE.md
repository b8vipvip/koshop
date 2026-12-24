# Read-only LHC DB359 release evidence

Use this operator-only helper after approving the KoShop test environment and
verifying the deployed release SHA. It complements the database updater UI;
it does **not** execute DDL, seed records, change the version marker, modify
customer data, or certify backup, restore, media cleanup or production rollout.

## Run in the actual approved runtime

Use the operator's **existing authorized LHC DB connection** in a private
bootstrapped CLI/runtime. Do not create a public diagnostic route, paste database
credentials or customer data into chat, or use an unrelated application server.
Include the checker on the exact release checkout and pass the selected LHC
connection. An example for an already bootstrapped LHC runtime:

```php
require_once '/path/to/koshop/scripts/verify-lhc-release-schema.php';
$db = ezcDbInstance::get();
$result = koshopVerifyLhcReleaseSchema($db);
echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
```

The helper intentionally refuses direct CLI execution without an existing
authorized connection. If using an operator-approved PDO connection instead,
pass that existing PDO object. The selected connection must be the intended LHC
database and have permission for SHOW metadata and the fixed read-only checks.

It verifies the required DB_VERSION marker exactly once, InnoDB base chat,
message, config, users and department tables, minimum native columns required
by current chat/read/authorization (including session hash, department
read-only marker and native fields used by the virtual front-end presence status
`user_status_front`, which is not a required SQL column), full KoShop-owned table column/engine/primary
contracts, exact full BTREE unread/idempotency/media indexes, exact `utf8mb4_bin` request-token collation in both ledger and media manifests, and the internal
unread cache singleton. A missing, malformed or unreadable check is false.
Report only the aggregate JSON check names and booleans. A false result requires
operator investigation; do not run schema repairs automatically or advance
the version marker manually.

DB359 rebuilds the indexed `request_id` columns of the ledger and media
manifest with a case-sensitive collation in an approved maintenance window.
Take and verify a backup first, pause sends/cleanup during the two-table
migration, then verify both exact collations before resuming traffic. Do not
reverse the collation in place after case-distinct new keys have been accepted;
that could introduce uniqueness conflicts. Use the documented, approved
backup/restore or forward-repair procedure instead.

## Compare actual PHP-FPM and CLI connection

Perform the same check in each authorized application runtime with the exact
same privately generated ephemeral comparison key (at least 32 bytes), passed
as the optional second argument, e.g. an operator-selected variable available
only in the private runtime. Do not commit or disclose the key. The output
contains a keyed comparison fingerprint of database name/host/port rather
than those identifiers. Unreadable/non-UTF-8 connection metadata yields a failed
check and no fingerprint, rather than hashing an empty value. Matching
fingerprints are useful connection-parity
evidence; mismatches require investigation. A null fingerprint means no
comparison was performed. This does not establish upload-root/mount identity. Perform the separate comparison below.


## Compare actual upload directory and mount

In each real authorized PHP-FPM and reconciliation CLI context, include the
read-only upload helper from the same deployed SHA and pass the **same**
private ephemeral comparison key used across those two checks:

```php
require_once '/path/to/koshop/scripts/verify-lhc-upload-parity.php';
$result = koshopVerifyLhcUploadParity($privateComparisonKey);
echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
```

The environment must explicitly set `KOSHOP_UPLOAD_DIR` in both runtimes.
The checker invokes the cleanup CLI's actual resolver and compares canonical
path, directory device/inode, Linux mount filesystem identity and host boot
identity with a keyed fingerprint. It does not list or open customer media
or write test files. Both checks must pass, both fingerprints must be equal,
and the reported SAPIs must be the actual PHP-FPM and CLI contexts. A missing
or ambiguous mount, absent key, inaccessible metadata or different fingerprint
is unresolved evidence; do not enable the media reconciliation timer on that
basis. Record only the redacted JSON results, not the private comparison key.

This comparison is designed for the intended same Linux host; differing boot,
mount namespace representation or other identity metadata may prevent a match
even when storage is shared. Investigate with the operator rather than
assuming success. Independently perform the controlled manual media cleanup
and write-access verification from the release checklist.

## Keep release evidence honest

Record the verified deployed full SHA, runtime versions, both independently
collected results, and comparison outcome. Separately verify the LHC admin
database-update page has no pending queries or conflicts. Keep backup and restore
evidence, real chat/send/idempotency and media checks, and actual HTTP/BFF
polling acceptance separate. A local/hosted synthetic fixture cannot satisfy
those production gates.
