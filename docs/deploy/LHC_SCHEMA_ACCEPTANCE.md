# Read-only LHC DB358 release evidence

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
message and config tables, full KoShop-owned table column/engine/primary
contracts, exact full BTREE unread/idempotency/media indexes, and the internal
unread cache singleton. A missing, malformed or unreadable check is false.
Report only the aggregate JSON check names and booleans. A false result requires
operator investigation; do not run schema repairs automatically or advance
the version marker manually.

## Compare actual PHP-FPM and CLI connection

Perform the same check in each authorized application runtime with the exact
same privately generated ephemeral comparison key (at least 32 bytes), passed
as the optional second argument, e.g. an operator-selected variable available
only in the private runtime. Do not commit or disclose the key. The output
contains a keyed comparison fingerprint of database name/host/port rather
than those identifiers. Matching fingerprints are useful connection-parity
evidence; mismatches require investigation. A null fingerprint means no
comparison was performed. This does not establish upload-root/mount identity,
which must be checked separately as documented in the media guide.

## Keep release evidence honest

Record the verified deployed full SHA, runtime versions, both independently
collected results, and comparison outcome. Separately verify the LHC admin
database-update page has no pending queries or conflicts. Keep backup and restore
evidence, real chat/send/idempotency and media checks, and actual HTTP/BFF
polling acceptance separate. A local/hosted synthetic fixture cannot satisfy
those production gates.
