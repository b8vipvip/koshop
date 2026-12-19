<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php';

class KoshopMigrationFakeDb {
    public array $queries = array();
    public array $failOn = array();

    public function query($sql) {
        $this->queries[] = $sql;
        if (in_array($sql, $this->failOn, true)) {
            throw new RuntimeException('simulated migration failure: ' . $sql);
        }
        return true;
    }
}

function assertMigrationGate($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$marker = "UPDATE `lh_chat_config` SET value = '358' WHERE `identifier` = 'version_updates' LIMIT 1;";
$migrations = array(
    'lh_koshop_media_uploads' => array('error' => true, 'queries' => array('CREATE TABLE migration_table')),
    'update_queries' => array('error' => true, 'queries' => array('ALTER TABLE migration_table ADD COLUMN x INT', $marker)),
);

$db = new KoshopMigrationFakeDb();
$db->failOn = array('CREATE TABLE migration_table');
$errors = erLhcoreClassUpdate::executeUpdateQueries($migrations, $db);
assertMigrationGate(count($errors) === 2, 'A failed migration must be reported and the version marker skip must be reported.');
assertMigrationGate(!in_array($marker, $db->queries, true), 'The DB version marker must not execute after a migration failure.');
assertMigrationGate(in_array('ALTER TABLE migration_table ADD COLUMN x INT', $db->queries, true), 'Independent migration queries should still be attempted.');

$retryDb = new KoshopMigrationFakeDb();
$retryErrors = erLhcoreClassUpdate::executeUpdateQueries($migrations, $retryDb);
assertMigrationGate($retryErrors === array(), 'A retry with successful queries should complete without errors.');
assertMigrationGate(in_array($marker, $retryDb->queries, true), 'The DB version marker should execute after all migrations succeed.');

$markerFailDb = new KoshopMigrationFakeDb();
$markerFailDb->failOn = array($marker);
$markerErrors = erLhcoreClassUpdate::executeUpdateQueries($migrations, $markerFailDb);
assertMigrationGate(count($markerErrors) === 1, 'A failed version marker must be reported.');
assertMigrationGate(in_array($marker, $markerFailDb->queries, true), 'The marker must be attempted after successful migration queries.');

$requiredIdempotencyIndexes = array(
    'chat_action_request' => 'ALTER TABLE idempotency ADD UNIQUE KEY chat_action_request (chat_id, action, request_id)',
    'created_at' => 'ALTER TABLE idempotency ADD KEY created_at (created_at)',
    'message_id' => 'ALTER TABLE idempotency ADD KEY message_id (message_id)',
);
$missingIdempotency = erLhcoreClassUpdate::getMissingIndexQueries(array('PRIMARY', 'created_at'), $requiredIdempotencyIndexes);
assertMigrationGate(array_keys($missingIdempotency) === array('chat_action_request', 'message_id'),
    'An existing idempotency table must schedule its missing unique request key and message lookup index.');
assertMigrationGate(erLhcoreClassUpdate::getMissingIndexQueries(array('PRIMARY', 'chat_action_request', 'created_at', 'message_id'), $requiredIdempotencyIndexes) === array(),
    'A fully indexed idempotency table must not schedule duplicate indexes.');

$requiredMediaIndexes = array(
    'upload_id' => 'ALTER TABLE media ADD UNIQUE KEY upload_id (upload_id)',
    'state_created' => 'ALTER TABLE media ADD KEY state_created (state, created_at)',
    'chat_request' => 'ALTER TABLE media ADD KEY chat_request (chat_id, request_id)',
    'state_updated' => 'ALTER TABLE media ADD KEY state_updated (state, updated_at, id)',
);
$missingMedia = erLhcoreClassUpdate::getMissingIndexQueries(array('PRIMARY', 'upload_id', 'state_created'), $requiredMediaIndexes);
assertMigrationGate(array_keys($missingMedia) === array('chat_request', 'state_updated'),
    'An existing media manifest table must schedule every missing lookup and cleanup index.');
assertMigrationGate(count(erLhcoreClassUpdate::getMissingIndexQueries(array(), $requiredMediaIndexes)) === 4,
    'A table with no secondary indexes must schedule the complete required index set.');
assertMigrationGate(count(erLhcoreClassUpdate::getMissingIndexQueries(array('PRIMARY', 'upload_id', 'state_created', 'chat_request', 'state_updated'), $requiredMediaIndexes)) === 0,
    'A fully indexed media manifest table must not schedule duplicate indexes.');

echo "PASS LHC DB version marker only advances after successful migrations." . PHP_EOL;
