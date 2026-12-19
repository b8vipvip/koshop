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

echo "PASS LHC DB version marker only advances after successful migrations." . PHP_EOL;
