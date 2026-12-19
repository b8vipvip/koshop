<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-media-upload.php';

function publicMediaCheck($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$db = new PDO('sqlite::memory:');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec('CREATE TABLE lh_koshop_media_uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    upload_id TEXT NOT NULL UNIQUE,
    chat_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    thumbnail_name TEXT NULL,
    state INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
)');
$db->exec('CREATE TABLE buyer_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)');
$dir = sys_get_temp_dir() . '/koshop-public-media-' . bin2hex(random_bytes(8));
mkdir($dir, 0750, true);

try {
    // Successful request: message and attached manifest commit together.
    $name = str_repeat('a', 40) . '.jpg';
    $uploadId = koshopRegisterMediaUpload($db, 7, 'buyer-success', $name, null, time(), $dir);
    file_put_contents($dir . '/' . $name, 'image-bytes');
    $messageId = koshopPersistPublicMediaUpload($db, $dir, $uploadId, function () use ($db) {
        $db->exec("INSERT INTO buyer_messages(body) VALUES ('persisted')");
        return (int)$db->lastInsertId();
    });
    publicMediaCheck($messageId === 1, 'Successful buyer message must be persisted.');
    publicMediaCheck(koshopMediaUploadState($db, $uploadId) === 1, 'Successful upload manifest must be attached.');
    publicMediaCheck(is_file($dir . '/' . $name), 'Attached media must remain on disk.');
    publicMediaCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($uploadId)), 'Attached upload guard must be removed.');

    // Failed message persistence: rollback and remove only manifest-owned files.
    $failedName = str_repeat('b', 40) . '.mp4';
    $failedId = koshopRegisterMediaUpload($db, 7, 'buyer-failure', $failedName, null, time(), $dir);
    file_put_contents($dir . '/' . $failedName, 'video-bytes');
    try {
        koshopPersistPublicMediaUpload($db, $dir, $failedId, function () {
            throw new RuntimeException('simulated message insert failure');
        });
        throw new RuntimeException('Expected failed persistence to throw.');
    } catch (RuntimeException $e) {
        publicMediaCheck($e->getMessage() === 'simulated message insert failure', 'Original persistence error must be preserved.');
    }
    publicMediaCheck(koshopMediaUploadState($db, $failedId) === null, 'Failed upload manifest must be removed after safe recovery.');
    publicMediaCheck(!file_exists($dir . '/' . $failedName), 'Failed upload file must be removed.');
    publicMediaCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($failedId)), 'Failed upload guard must be removed.');

    // Simulate process death after file move but before message transaction.
    $staleName = str_repeat('c', 40) . '.webp';
    $staleId = koshopRegisterMediaUpload($db, 7, 'buyer-process-death', $staleName, null, time(), $dir);
    file_put_contents($dir . '/' . $staleName, 'orphaned-by-process-death');
    $cleanup = koshopCleanupStaleMediaUploads($db, $dir, time() + 90000, 3600, 100);
    publicMediaCheck($cleanup['removed_rows'] === 1, 'Stale pending buyer manifest must be reclaimed.');
    publicMediaCheck(koshopMediaUploadState($db, $staleId) === null, 'Process-death manifest must be deleted after safe cleanup.');
    publicMediaCheck(!file_exists($dir . '/' . $staleName), 'Process-death orphan must be removed.');
    publicMediaCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($staleId)), 'Process-death guard must be removed.');

    echo "PASS public buyer media upload recovery: commit, rollback, and stale process-death cleanup." . PHP_EOL;
} finally {
    foreach (glob($dir . '/*') ?: array() as $path) if (is_file($path)) unlink($path);
    foreach (glob($dir . '/.*') ?: array() as $path) if (is_file($path)) unlink($path);
    rmdir($dir);
}
