<?php

require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';

function mediaReconcileCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

function mediaReconcileSchema(string $source, string $label): string {
    $pattern = '/CREATE TABLE IF NOT EXISTS `lh_koshop_media_uploads` \\([\\s\\S]*?\\) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;/';
    if (preg_match($pattern, $source, $matches) !== 1) {
        throw new RuntimeException('Could not find media upload schema in ' . $label);
    }
    return str_replace('\\\\n', "\\n", $matches[0]);
}

$lhcRoot = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web';
$installSource = file_get_contents($lhcRoot . '/cli/lib/install.php');
$upgradeSource = file_get_contents($lhcRoot . '/lib/core/lhcore/lhupdate.php');
$installSchema = mediaReconcileSchema($installSource, 'fresh installer');
$upgradeSchema = mediaReconcileSchema($upgradeSource, 'database update screen');
mediaReconcileCheck($installSchema === $upgradeSchema, 'Fresh install and database update media schemas must match');
foreach (array('upload_id', 'chat_id', 'request_id', 'file_name', 'thumbnail_name', 'state', 'created_at', 'updated_at', 'state_created', 'chat_request') as $required) {
    mediaReconcileCheck(strpos($installSchema, $required) !== false, 'Media upload schema is missing ' . $required);
}

$db = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
$db->exec('CREATE TABLE lh_koshop_media_uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    upload_id TEXT NOT NULL UNIQUE,
    chat_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    thumbnail_name TEXT DEFAULT NULL,
    state INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
)');

$dir = sys_get_temp_dir() . '/koshop-media-reconcile-' . bin2hex(random_bytes(6));
if (!mkdir($dir, 0700, true)) throw new RuntimeException('Could not create test upload directory');

try {
    $missingDb = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
    $missingTableFailed = false;
    try {
        koshopRegisterMediaUpload($missingDb, 44, 'missing-manifest-table', str_repeat('f', 40) . '.jpg', null, 1000, $dir);
    } catch (Throwable $e) {
        $missingTableFailed = true;
    }
    mediaReconcileCheck($missingTableFailed, 'Missing manifest table must fail the upload registration');
    mediaReconcileCheck(count(glob($dir . '/.koshop-media-*.guard') ?: array()) === 0, 'Failed manifest preparation must remove its guard file');

    $file = str_repeat('a', 40) . '.mp4';
    $thumb = str_repeat('b', 40) . '.jpg';
    file_put_contents($dir . '/' . $file, 'video');
    file_put_contents($dir . '/' . $thumb, 'thumbnail');

    $uploadId = koshopRegisterMediaUpload($db, 44, 'request-hard-crash', $file, $thumb, 1000, $dir);
    mediaReconcileCheck(koshopMediaUploadState($db, $uploadId) === 0, 'New manifest must be pending');

    $result = koshopCleanupStaleMediaUploads($db, $dir, 200000, 3600, 100);
    mediaReconcileCheck($result['claimed'] === 1, 'Stale pending manifest must be claimed');
    mediaReconcileCheck($result['removed_files'] === 2, 'Both interrupted upload files must be removed');
    mediaReconcileCheck($result['removed_rows'] === 1, 'Reconciled manifest must be deleted');
    mediaReconcileCheck(!file_exists($dir . '/' . $file) && !file_exists($dir . '/' . $thumb), 'Orphan files must be gone');

    $attachedFile = str_repeat('c', 40) . '.png';
    file_put_contents($dir . '/' . $attachedFile, 'attached');
    $attachedId = koshopRegisterMediaUpload($db, 44, 'request-attached', $attachedFile, null, 1000, $dir);
    koshopMarkMediaUploadAttached($db, $attachedId, 1001);
    koshopRemoveMediaUploadGuard($dir, $attachedId);
    $result = koshopCleanupStaleMediaUploads($db, $dir, 200000, 3600, 100);
    mediaReconcileCheck($result['removed_rows'] === 0, 'Attached media must never be reclaimed');
    mediaReconcileCheck(file_exists($dir . '/' . $attachedFile), 'Attached media file must remain');

    $retryFile = str_repeat('d', 40) . '.webp';
    file_put_contents($dir . '/' . $retryFile, 'retry');
    $retryId = koshopRegisterMediaUpload($db, 44, 'request-retry-cleanup', $retryFile, null, 1000, $dir);
    $wrongDir = $dir . '-wrong';
    if (!mkdir($wrongDir, 0700, true)) throw new RuntimeException('Could not create wrong upload directory');
    $unavailable = koshopCleanupStaleMediaUploads($db, $wrongDir, 200000, 3600, 100);
    mediaReconcileCheck($unavailable['failed'] === 1, 'An existing but incorrect storage directory must not delete the manifest');
    mediaReconcileCheck(koshopMediaUploadState($db, $retryId) === 2, 'A wrong-directory claim must remain retryable');
    mediaReconcileCheck(file_exists($dir . '/' . $retryFile), 'A wrong-directory sweep must preserve the original media file');
    $retried = koshopCleanupStaleMediaUploads($db, $dir, 200001, 3600, 100);
    mediaReconcileCheck($retried['removed_rows'] === 1, 'Interrupted cleanup claim must be retried');
    mediaReconcileCheck(!file_exists($dir . '/' . $retryFile), 'Retried cleanup must remove the orphan');

    $outside = $dir . '-outside';
    file_put_contents($outside, 'must-not-delete');
    $unsafeId = bin2hex(random_bytes(16));
    $stmt = $db->prepare('INSERT INTO lh_koshop_media_uploads (upload_id, chat_id, request_id, file_name, state, created_at, updated_at) VALUES (?, 44, ?, ?, 0, 1000, 1000)');
    $stmt->execute(array($unsafeId, 'unsafe-name', '../' . basename($outside)));
    file_put_contents($dir . '/' . koshopMediaUploadGuardName($unsafeId), 'koshop-media-upload:' . $unsafeId . "\\n");
    $unsafe = koshopCleanupStaleMediaUploads($db, $dir, 200000, 3600, 100);
    mediaReconcileCheck($unsafe['failed'] === 1, 'Unsafe file paths must be rejected');
    mediaReconcileCheck(file_exists($outside), 'Cleanup must never unlink a path outside the upload directory');
    $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id = ?')->execute(array($unsafeId));

    for ($i = 0; $i < 100; $i++) {
        koshopRegisterMediaUpload($db, 44, 'blocked-' . $i, 'legacy-' . $i . '.jpg', null, 1000, $dir);
    }
    $cleanable = str_repeat('e', 40) . '.jpg';
    file_put_contents($dir . '/' . $cleanable, 'interrupted upload');
    $cleanableId = koshopRegisterMediaUpload($db, 44, 'cleanable-after-blocked', $cleanable, null, 1000, $dir);
    $blockedBatch = koshopCleanupStaleMediaUploads($db, $dir, 200100);
    mediaReconcileCheck($blockedBatch['failed'] === 100, 'The first batch must preserve the blocked manifests');
    mediaReconcileCheck(file_exists($dir . '/' . $cleanable), 'The first batch has reached its size limit');
    $nextBatch = koshopCleanupStaleMediaUploads($db, $dir, 200101);
    mediaReconcileCheck($nextBatch['removed_rows'] === 1, 'Previously failed rows must not monopolize subsequent sweeps');
    mediaReconcileCheck(koshopMediaUploadState($db, $cleanableId) === null, 'The next sweep must reclaim the valid manifest');
    mediaReconcileCheck(!file_exists($dir . '/' . $cleanable), 'The next sweep must remove the orphan');
    mediaReconcileCheck((int)$db->query('SELECT COUNT(*) FROM lh_koshop_media_uploads WHERE state = 2')->fetchColumn() === 100, 'Failed cleanup claims remain retryable');
    mediaReconcileCheck(file_exists($dir . '/' . $attachedFile), 'Attached media must remain untouched across sweeps');

    echo "Seller media upload reconciliation checks passed.\n";
} finally {
    foreach (glob($dir . '/{,.}*', GLOB_BRACE) ?: array() as $path) {
        if (is_file($path) || is_link($path)) @unlink($path);
    }
    @rmdir($dir);
    @rmdir($dir . '-wrong');
    @unlink($dir . '-outside');
}
