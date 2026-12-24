<?php

require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';

// Cron must fail closed instead of silently using a default path when its
// service environment is missing or points at a nonexistent mount.
try {
    koshopResolveConfiguredMediaUploadDirectory('');
    throw new RuntimeException('Missing cron upload directory must fail closed');
} catch (RuntimeException $e) {
    mediaReconcileCheck(strpos($e->getMessage(), 'KOSHOP_UPLOAD_DIR') !== false,
        'Missing cron upload directory must report an explicit configuration error');
}
$configuredDir = sys_get_temp_dir() . '/koshop-media-config-' . bin2hex(random_bytes(5));
if (!mkdir($configuredDir, 0700, true)) throw new RuntimeException('Could not create configured directory fixture');
mediaReconcileCheck(koshopResolveConfiguredMediaUploadDirectory($configuredDir) === realpath($configuredDir),
    'Configured media directory must resolve to its canonical path');
mediaReconcileCheck(strpos(file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhcron/koshop_media_uploads.php'), 'koshopResolveConfiguredMediaUploadDirectory()') !== false,
    'Cron must use the explicit configured media directory resolver');
mediaReconcileCheck(strpos(file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhcron/koshop_media_uploads.php'), '$retentionSeconds, 500, true)') !== false,
    'Cron must opt in to durable attached purge rotation');
@rmdir($configuredDir);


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
foreach (array('upload_id', 'chat_id', 'request_id', 'file_name', 'thumbnail_name', 'state', 'created_at', 'updated_at', 'state_created', 'state_updated', 'chat_request') as $required) {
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
$db->exec('CREATE INDEX state_updated ON lh_koshop_media_uploads (state, updated_at, id)');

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

    // Load the actual registration implementation into an isolated namespace,
    // allowing a deterministic short fwrite (e.g. filesystem capacity reached).
    $mediaSource = file_get_contents($lhcRoot . '/modules/lhkoshopchat/media-upload-reconciliation.php');
    eval('namespace KoshopShortGuardWrite; use \PDO; use \RuntimeException; use \Throwable; '
        . 'function fwrite($handle, $contents) { return \fwrite($handle, substr($contents, 0, 1)); } '
        . substr($mediaSource, strlen('<?php')));
    $shortWriteRejected = false;
    try {
        \KoshopShortGuardWrite\koshopRegisterMediaUpload($db, 44, 'short-guard-write', str_repeat('f', 40) . '.jpg', null, 1000, $dir);
    } catch (RuntimeException $e) {
        $shortWriteRejected = strpos($e->getMessage(), 'Unable to persist media upload storage guard') !== false;
    }
    mediaReconcileCheck($shortWriteRejected, 'Short guard writes must fail registration');
    mediaReconcileCheck((int)$db->query('SELECT COUNT(*) FROM lh_koshop_media_uploads')->fetchColumn() === 0,
        'Short guard writes must not create a manifest');
    mediaReconcileCheck(count(glob($dir . '/.koshop-media-*.guard') ?: array()) === 0,
        'Short guard writes must remove their incomplete guard');

    // A failed physical guard sync (file or Linux parent-directory entry)
    // must stop registration before the independently committed manifest.
    foreach (array('KoshopGuardFileSyncFailure' => false, 'KoshopGuardDirectorySyncFailure' => true) as $namespace => $directoryOnly) {
        if ($directoryOnly && PHP_OS_FAMILY === 'Windows') continue;
        $syncBody = $directoryOnly
            ? 'if ((\fstat($handle)["mode"] & 0170000) === 0040000) return false; return \fsync($handle);'
            : 'return false;';
        eval('namespace ' . $namespace . '; use \PDO; use \RuntimeException; use \Throwable; '
            . 'function fsync($handle) {' . $syncBody . '} '
            . substr($mediaSource, strlen('<?php')));
        $failed = false;
        try {
            $register = $namespace . '\\koshopRegisterMediaUpload';
            $register($db, 44, 'guard-sync-failure', str_repeat('f', 40) . '.jpg', null, 1000, $dir);
        } catch (RuntimeException $e) {
            $failed = strpos($e->getMessage(), 'persist media upload storage guard') !== false;
        }
        mediaReconcileCheck($failed, 'Failed guard sync must stop before creating a durable manifest: ' . $namespace);
        mediaReconcileCheck((int)$db->query('SELECT COUNT(*) FROM lh_koshop_media_uploads')->fetchColumn() === 0,
            'Failed guard sync must leave no committed manifest');
        mediaReconcileCheck(count(glob($dir . '/.koshop-media-*.guard') ?: array()) === 0,
            'Failed guard sync must remove the unregistered guard');
    }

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



    // Remove earlier attached test manifests while retaining their files; the
    // following retention assertions use an isolated fixture set.
    $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id IN (?, ?)')->execute(array($attachedId));

    // Old attached manifest metadata is purged in bounded batches only; its
    // message media file and any recent/pending manifests must remain intact.
    $oldAttachedFile = str_repeat('5', 40) . '.jpg';
    file_put_contents($dir . '/' . $oldAttachedFile, 'still-attached-media');
    $oldAttachedId = koshopRegisterMediaUpload($db, 44, 'attached-old-metadata', $oldAttachedFile, null, 1000, $dir);
    koshopMarkMediaUploadAttached($db, $oldAttachedId, 1001);
    koshopRemoveMediaUploadGuard($dir, $oldAttachedId);

    $recentAttachedFile = str_repeat('6', 40) . '.jpg';
    file_put_contents($dir . '/' . $recentAttachedFile, 'recent-attached-media');
    $recentAttachedId = koshopRegisterMediaUpload($db, 44, 'attached-recent-metadata', $recentAttachedFile, null, 199000, $dir);
    koshopMarkMediaUploadAttached($db, $recentAttachedId, 199000);
    koshopRemoveMediaUploadGuard($dir, $recentAttachedId);

    $pendingRetainId = koshopRegisterMediaUpload($db, 44, 'pending-retain', str_repeat('7', 40) . '.jpg', null, 1000, $dir);
    $db->prepare('UPDATE lh_koshop_media_uploads SET state = 2 WHERE upload_id = ?')->execute(array($pendingRetainId));

    $purged = koshopPurgeAttachedMediaUploadMetadata($db, $dir, 200000, 86400, 1);
    mediaReconcileCheck($purged['deleted_rows'] === 1, 'Attached metadata purge must respect its batch limit');
    mediaReconcileCheck(koshopMediaUploadState($db, $oldAttachedId) === null, 'Old attached metadata must be purged');
    mediaReconcileCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($oldAttachedId)), 'Old attached guard must be removed after metadata retention');
    mediaReconcileCheck(file_get_contents($dir . '/' . $oldAttachedFile) === 'still-attached-media', 'Purging metadata must never delete attached media files');
    mediaReconcileCheck(koshopMediaUploadState($db, $recentAttachedId) === 1, 'Recent attached metadata must be retained');
    mediaReconcileCheck(koshopMediaUploadState($db, $pendingRetainId) === 2, 'Pending/claimed manifests must never be purged by attached retention');

    $purgedAgain = koshopPurgeAttachedMediaUploadMetadata($db, $dir, 200000, 86400, 500);
    mediaReconcileCheck($purgedAgain['deleted_rows'] === 0, 'No additional old attached metadata should remain in this fixture');
    mediaReconcileCheck(file_exists($dir . '/' . $recentAttachedFile), 'Recent attached media must remain');
    $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id = ?')->execute(array($pendingRetainId));

    // A dangling guard is not an absent guard. It must preserve metadata,
    // even though file_exists() returns false for the symbolic link.
    $danglingId = koshopRegisterMediaUpload($db, 44, 'attached-dangling-guard', str_repeat('8', 40) . '.jpg', null, 1000, $dir);
    koshopMarkMediaUploadAttached($db, $danglingId, 1001);
    $danglingPath = $dir . '/' . koshopMediaUploadGuardName($danglingId);
    unlink($danglingPath);
    if (!symlink($dir . '/nonexistent-target', $danglingPath)) throw new RuntimeException('Could not create dangling guard fixture');
    $danglingPurge = koshopPurgeAttachedMediaUploadMetadata($db, $dir, 200000, 86400, 500);
    mediaReconcileCheck($danglingPurge['failed'] === 1 && $danglingPurge['deleted_rows'] === 0,
        'A dangling guard must block attached metadata purge');
    mediaReconcileCheck(is_link($danglingPath) && koshopMediaUploadState($db, $danglingId) === 1,
        'A dangling guard and its attached manifest must remain for recovery');
    unlink($danglingPath);
    $recoveredPurge = koshopPurgeAttachedMediaUploadMetadata($db, $dir, 200001, 86400, 500);
    mediaReconcileCheck($recoveredPurge['deleted_rows'] === 1 && koshopMediaUploadState($db, $danglingId) === null,
        'Resolved guard can be purged normally');

    // A response-path error may occur after commit while the DB is temporarily
    // unreachable. The recovery handler must preserve the attached bytes and
    // guard, then safely resolve the manifest when the database comes back.
    $ambiguousFile = str_repeat('1', 40) . '.jpg';
    $ambiguousId = koshopRegisterMediaUpload($db, 44, 'response-lost-committed', $ambiguousFile, null, 1000, $dir);
    file_put_contents($dir . '/' . $ambiguousFile, 'committed content');
    koshopMarkMediaUploadAttached($db, $ambiguousId, 1001);
    $unreachableDb = new class extends PDO {
        public function __construct() {}
        public function inTransaction(): bool { return false; }
        public function getAttribute(int $attribute): mixed { return PDO::ATTR_DRIVER_NAME === $attribute ? 'sqlite' : null; }
        public function prepare(string $query, array $options = array()): PDOStatement|false {
            throw new PDOException('simulated unavailable manifest state: PRIVATE_RECOVERY_FIXTURE');
        }
    };
    $recoveryLog = tempnam(sys_get_temp_dir(), 'koshop-media-log-');
    $previousLog = ini_get('error_log');
    try {
        ini_set('error_log', $recoveryLog);
        mediaReconcileCheck(!koshopRecoverFailedMediaUpload($unreachableDb, $dir, $ambiguousId), 'An unavailable database must defer media recovery');
        $diagnostic = file_get_contents($recoveryLog);
        mediaReconcileCheck(strpos($diagnostic, 'Failed to verify/recover media upload manifest') !== false,
            'Recovery failure must retain an operator diagnostic');
        mediaReconcileCheck(strpos($diagnostic, 'PRIVATE_RECOVERY_FIXTURE') === false,
            'Recovery logs must not disclose raw database exception details');
    } finally {
        ini_set('error_log', $previousLog);
        unlink($recoveryLog);
    }
    mediaReconcileCheck(file_get_contents($dir . '/' . $ambiguousFile) === 'committed content', 'An ambiguous commit must not remove attached media');
    mediaReconcileCheck(is_file($dir . '/' . koshopMediaUploadGuardName($ambiguousId)), 'An ambiguous commit must retain its guard');
    mediaReconcileCheck(koshopRecoverFailedMediaUpload($db, $dir, $ambiguousId), 'Recovered attached state should resolve safely');
    mediaReconcileCheck(koshopMediaUploadState($db, $ambiguousId) === 1 && is_file($dir . '/' . $ambiguousFile), 'Confirmed attached media must remain');
    mediaReconcileCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($ambiguousId)), 'Confirmed attached upload may remove its guard');

    $pendingFile = str_repeat('2', 40) . '.jpg';
    $pendingId = koshopRegisterMediaUpload($db, 44, 'confirmed-rollback', $pendingFile, null, 1000, $dir);
    file_put_contents($dir . '/' . $pendingFile, 'orphan');
    $db->beginTransaction();
    mediaReconcileCheck(!koshopRecoverFailedMediaUpload($db, $dir, $pendingId), 'Unresolved transaction must defer cleanup');
    $db->rollBack();
    mediaReconcileCheck(is_file($dir . '/' . $pendingFile), 'Unresolved database transaction must preserve stored media');
    mediaReconcileCheck(koshopRecoverFailedMediaUpload($db, $dir, $pendingId), 'Confirmed pending upload should clean up immediately');
    mediaReconcileCheck(koshopMediaUploadState($db, $pendingId) === null && !file_exists($dir . '/' . $pendingFile), 'Confirmed rollback removes orphan and manifest');

    $blockedFile = str_repeat('3', 40) . '.jpg';
    $blockedId = koshopRegisterMediaUpload($db, 44, 'unexpected-directory', $blockedFile, null, 1000, $dir);
    mkdir($dir . '/' . $blockedFile);
    mediaReconcileCheck(!koshopRecoverFailedMediaUpload($db, $dir, $blockedId), 'A non-file at the media path must defer request cleanup');
    mediaReconcileCheck(koshopMediaUploadState($db, $blockedId) === 2, 'Blocked request cleanup preserves its retryable cleanup claim');
    $blockedSweep = koshopCleanupStaleMediaUploads($db, $dir, 200000, 3600, 100);
    mediaReconcileCheck($blockedSweep['failed'] === 1 && $blockedSweep['removed_rows'] === 0, 'Cron must not consume the manifest of a non-file path');
    mediaReconcileCheck(koshopMediaUploadState($db, $blockedId) === 2 && is_dir($dir . '/' . $blockedFile), 'Blocked cron cleanup retains directory and claim');
    rmdir($dir . '/' . $blockedFile);
    $resolvedSweep = koshopCleanupStaleMediaUploads($db, $dir, 200001, 3600, 100);
    mediaReconcileCheck($resolvedSweep['removed_rows'] === 1, 'Once the blocked path is resolved, cron can consume the original claim');

    $legacyId = bin2hex(random_bytes(16));
    $legacyFile = str_repeat('4', 40) . '.jpg';
    $legacyInsert = $db->prepare('INSERT INTO lh_koshop_media_uploads (upload_id, chat_id, request_id, file_name, state, created_at, updated_at) VALUES (?, 44, ?, ?, 0, 1000, 1000)');
    $legacyInsert->execute(array($legacyId, 'legacy-no-guard', $legacyFile));
    file_put_contents($dir . '/' . $legacyFile, 'legacy file');
    mediaReconcileCheck(!koshopRecoverFailedMediaUpload($db, $dir, $legacyId), 'Legacy manifest without guard must not be consumed by request recovery');
    $legacySweep = koshopCleanupStaleMediaUploads($db, $dir, 200000, 3600, 100);
    mediaReconcileCheck($legacySweep['failed'] === 1 && $legacySweep['removed_rows'] === 0, 'Legacy manifest remains available for explicit inventory');
    mediaReconcileCheck(is_file($dir . '/' . $legacyFile) && koshopMediaUploadState($db, $legacyId) === 2, 'Legacy files and manifest are retained');
    $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id = ?')->execute(array($legacyId));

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

    mediaReconcileCheck(!koshopMediaReconciliationHasFailures(array('failed' => 0), array('failed' => 0)), 'A clean run or a run skipped because another worker owns the lock must exit successfully.');
    mediaReconcileCheck(koshopMediaReconciliationHasFailures(array('failed' => 1), array('failed' => 0)), 'A blocked stale-upload cleanup must make the cron report failure.');
    mediaReconcileCheck(koshopMediaReconciliationHasFailures(array('failed' => 0), array('failed' => 1)), 'A blocked attached-manifest purge must make the cron report failure.');
    mediaReconcileCheck(koshopMediaReconciliationHasFailures(array('failed' => 2), array('failed' => 3)), 'Failures from both cron phases must remain visible.');
    echo "Seller media upload reconciliation checks passed.\n";
} finally {
    foreach (glob($dir . '/{,.}*', GLOB_BRACE) ?: array() as $path) {
        if (is_file($path) || is_link($path)) @unlink($path);
        else if (is_dir($path) && !in_array(basename($path), array('.', '..'), true)) @rmdir($path);
    }
    @rmdir($dir);
    @rmdir($dir . '-wrong');
    @unlink($dir . '-outside');
}


// A deterministic state change after the pending SELECT models a successful
// attachment arriving before a failed request tries to reclaim its files.
class MediaClaimRaceDb extends PDO {
    public bool $attachAfterRead=false;
}
class MediaClaimRaceStatement extends PDOStatement {
    protected function __construct(private MediaClaimRaceDb $db) {}
    public function fetch(int $mode=PDO::FETCH_DEFAULT,int $cursorOrientation=PDO::FETCH_ORI_NEXT,int $cursorOffset=0): mixed {
        $row=parent::fetch($mode,$cursorOrientation,$cursorOffset);
        if ($this->db->attachAfterRead && is_array($row) && (int)($row['state']??-1)===0
            && str_starts_with($this->queryString,'SELECT upload_id, file_name, thumbnail_name, state')) {
            $this->db->attachAfterRead=false;
            koshopMarkMediaUploadAttached($this->db,$row['upload_id'],1001);
        }
        return $row;
    }
}
function verifyMediaClaimRace(MediaClaimRaceDb $db): void {
    $db->setAttribute(PDO::ATTR_STATEMENT_CLASS,[MediaClaimRaceStatement::class,[$db]]);
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec($driver==='mysql'
        ? 'CREATE TEMPORARY TABLE lh_koshop_media_uploads (id INTEGER PRIMARY KEY AUTO_INCREMENT,upload_id VARCHAR(32) UNIQUE,chat_id INTEGER,request_id VARCHAR(128),file_name VARCHAR(80),thumbnail_name VARCHAR(80),state INTEGER,created_at INTEGER,updated_at INTEGER) ENGINE=InnoDB'
        : 'CREATE TEMPORARY TABLE lh_koshop_media_uploads (id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT UNIQUE,chat_id INTEGER,request_id TEXT,file_name TEXT,thumbnail_name TEXT,state INTEGER,created_at INTEGER,updated_at INTEGER)');
    $dir=sys_get_temp_dir().'/koshop-media-claim-'.bin2hex(random_bytes(6));
    if(!mkdir($dir,0700))throw new RuntimeException('Could not create media claim fixture');
    try {
        $file=str_repeat('a',40).'.jpg';
        $uploadId=koshopRegisterMediaUpload($db,7,'fixture-commit-race',$file,null,1000,$dir);
        file_put_contents($dir.'/'.$file,'committed fixture bytes');
        $db->attachAfterRead=true;
        mediaReconcileCheck(!koshopRecoverFailedMediaUpload($db,$dir,$uploadId),'Lost recovery claim must defer cleanup');
        mediaReconcileCheck(koshopMediaUploadState($db,$uploadId)===1 && is_file($dir.'/'.$file) && file_get_contents($dir.'/'.$file)==='committed fixture bytes',
            'Attachment committed after pending read must preserve both message media and manifest');
        mediaReconcileCheck(koshopRecoverFailedMediaUpload($db,$dir,$uploadId),'Current attached state can resolve guard on retry');
        mediaReconcileCheck(is_file($dir.'/'.$file),'Resolving attached state must not remove media');
        // A committed row is not proof that its local guard can be removed.
        $guard=$dir.'/'.koshopMediaUploadGuardName($uploadId);
        file_put_contents($guard,'damaged fixture guard');
        mediaReconcileCheck(!koshopRecoverFailedMediaUpload($db,$dir,$uploadId),'Damaged guard must defer attached cleanup');
        mediaReconcileCheck(file_get_contents($guard)==='damaged fixture guard','Do not remove unverified guard');
        file_put_contents($guard,str_repeat('x',8192));
        mediaReconcileCheck(!koshopRecoverFailedMediaUpload($db,$dir,$uploadId),'Oversized invalid guard must be preserved');
        mediaReconcileCheck(filesize($guard)===8192,'Invalid guard is not truncated');
        unlink($guard);
        $target=$dir.'/unrelated-fixture';
        file_put_contents($target,'unrelated');
        symlink($target,$guard);
        mediaReconcileCheck(!koshopRemoveMediaUploadGuard($dir,$uploadId)&&is_link($guard),'Guard symlink must not be consumed');
        mediaReconcileCheck(file_get_contents($target)==='unrelated','Other file remains untouched');
        unlink($guard);
        file_put_contents($guard,'koshop-media-upload:'.$uploadId."\\n");
        mediaReconcileCheck(koshopRecoverFailedMediaUpload($db,$dir,$uploadId),'Correct guard can be removed on retry');
        mediaReconcileCheck(!file_exists($guard)&&is_file($dir.'/'.$file)&&koshopMediaUploadState($db,$uploadId)===1,'Attached files and manifest remain untouched');
        // Use the existing LHC table shape, isolated as a temporary table.
        $db->exec($driver==='mysql'
            ? 'CREATE TEMPORARY TABLE lh_chat_config (`identifier` VARCHAR(50) PRIMARY KEY,`value` TEXT NOT NULL,`type` INTEGER NOT NULL,`hidden` INTEGER NOT NULL,`explain` VARCHAR(250) NOT NULL) ENGINE=InnoDB'
            : 'CREATE TEMPORARY TABLE lh_chat_config (`identifier` TEXT PRIMARY KEY,`value` TEXT NOT NULL,`type` INTEGER NOT NULL,`hidden` INTEGER NOT NULL,`explain` TEXT NOT NULL)');
        // Remove the preceding old attachment metadata (never the media).
        $initial=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200000,86400,500,true);
        mediaReconcileCheck($initial['deleted_rows']===1 && is_file($dir.'/'.$file),'First old attachment metadata is removable');
        $blocked=[];
        for($i=0;$i<4;$i++){
            $name=str_pad(dechex(100+$i),40,'0',STR_PAD_LEFT).'.jpg';
            $id=koshopRegisterMediaUpload($db,7,'blocked-attachment-'.$i,$name,null,1000,$dir);
            koshopMarkMediaUploadAttached($db,$id,1001);
            file_put_contents($dir.'/'.koshopMediaUploadGuardName($id),'damaged fixture '.$i);
            file_put_contents($dir.'/'.$name,'attached fixture '.$i);
            $blocked[]=array($id,$name);
        }
        $goodFile=str_repeat('b',40).'.jpg';
        $good=koshopRegisterMediaUpload($db,7,'good-after-blocked',$goodFile,null,1000,$dir);
        koshopMarkMediaUploadAttached($db,$good,1001);
        file_put_contents($dir.'/'.$goodFile,'attached good fixture');
        $recent=koshopRegisterMediaUpload($db,7,'recent-attachment',str_repeat('c',40).'.jpg',null,200000,$dir);
        koshopMarkMediaUploadAttached($db,$recent,200000);
        $pending=koshopRegisterMediaUpload($db,7,'pending-attachment',str_repeat('d',40).'.jpg',null,1000,$dir);
        $first=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200000,86400,2,true);
        mediaReconcileCheck($first['failed']===2 && $first['deleted_rows']===0,'First batch is entirely blocked');
        $checkpoint=$db->query("SELECT `value`,`hidden` FROM lh_chat_config WHERE `identifier`='koshop_media_attached_purge_cursor_v1'")->fetch(PDO::FETCH_ASSOC);
        $value=json_decode($checkpoint['value'],true);
        mediaReconcileCheck((int)$checkpoint['hidden']===1 && $value['updated_at']===1001 && $value['id']>0,'Persist indexed keyset cursor without attachment data');
        $second=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200000,86400,2,true);
        mediaReconcileCheck($second['failed']===2 && $second['deleted_rows']===0,'Second pass must reach different tied timestamps');
        $third=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200000,86400,2,true);
        mediaReconcileCheck($third['deleted_rows']===1 && $third['failed']===0,'Later valid attachment must not be starved');
        mediaReconcileCheck(koshopMediaUploadState($db,$good)===null && is_file($dir.'/'.$goodFile),'Purge removes metadata, never attached media');
        mediaReconcileCheck(koshopMediaUploadState($db,$recent)===1 && koshopMediaUploadState($db,$pending)===0,'Recent and pending manifests remain outside retention selection');
        foreach($blocked as [$id,$name]){
            mediaReconcileCheck(koshopMediaUploadState($db,$id)===1 && is_file($dir.'/'.$name),'Blocked attached metadata and file remain');
        }
        mediaReconcileCheck((int)$db->query('SELECT COUNT(*) FROM lh_koshop_media_uploads WHERE state = 1 AND updated_at = 1001')->fetchColumn()===4,'Retry order must not rewrite attachment timestamps');
        // Once the sweep wraps, a repaired guard from the first page is retried.
        file_put_contents($dir.'/'.koshopMediaUploadGuardName($blocked[0][0]),'koshop-media-upload:'.$blocked[0][0]."\\n");
        $repair=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200001,86400,2,true);
        mediaReconcileCheck($repair['deleted_rows']===1 && $repair['failed']===1 && koshopMediaUploadState($db,$blocked[0][0])===null,'Wrapping retries repaired earlier entries');
        mediaReconcileCheck(is_file($dir.'/'.$blocked[0][1]),'Repaired guard does not delete attached media');
        // Corrupted owned checkpoint starts a bounded fresh scan, not a delete-all.
        $db->exec("UPDATE lh_chat_config SET `value`='corrupt' WHERE `identifier`='koshop_media_attached_purge_cursor_v1'");
        $reset=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200002,86400,1,true);
        mediaReconcileCheck($reset['failed']===1 && $reset['deleted_rows']===0,'Corrupted owned cursor starts a bounded scan');
        $saved=json_decode($db->query("SELECT `value` FROM lh_chat_config WHERE `identifier`='koshop_media_attached_purge_cursor_v1'")->fetchColumn(),true);
        mediaReconcileCheck(is_int($saved['id']) && $saved['updated_at']===1001,'Corrupted cursor is repaired transactionally');
        // An unexpected record using the reserved key is never overwritten.
        $db->exec("UPDATE lh_chat_config SET `hidden`=0 WHERE `identifier`='koshop_media_attached_purge_cursor_v1'");
        $refused=false;
        try{koshopPurgeAttachedMediaUploadMetadata($db,$dir,200002,86400,2,true);}
        catch(RuntimeException $e){$refused=strpos($e->getMessage(),'cursor key is not owned')!==false;}
        mediaReconcileCheck($refused && koshopMediaUploadState($db,$blocked[1][0])===1,'Unexpected checkpoint ownership fails closed');
        echo 'PASS durable attached purge fairness (' . $driver . ')' . PHP_EOL;
        echo 'PASS pending media claim and verified attached guard cleanup (' . $driver . ')' . PHP_EOL;
    } finally {
        foreach(glob($dir.'/{,.}*',GLOB_BRACE)?:[] as $path) if(is_file($path)||is_link($path))unlink($path);
        rmdir($dir);
    }
}
verifyMediaClaimRace(new MediaClaimRaceDb('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyMediaClaimRace(new MediaClaimRaceDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[
        PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false
    ]));
}

require_once $lhcRoot . '/modules/lhkoshopchat/media-upload-validation.php';
$uploadProbeCalls=0;
$probe=function($path)use(&$uploadProbeCalls){$uploadProbeCalls++;return false;};
foreach([null,[],['error'=>[0]],['error'=>'0'],['error'=>0,'size'=>[1],'name'=>'x','tmp_name'=>'fixture'],
         ['error'=>0,'size'=>1,'name'=>['x'],'tmp_name'=>'fixture'],['error'=>0,'size'=>1,'name'=>'x','tmp_name'=>['fixture']]] as $invalid){
    $result=koshopValidateMediaUploadPart($invalid,'image',$probe);
    mediaReconcileCheck(!$result['ok']&&$result['status']===422,'Malformed multipart shape must fail before file probing');
}
mediaReconcileCheck($uploadProbeCalls===0,'Invalid shape cannot invoke upload/file probe');
mediaReconcileCheck(koshopValidateMediaUploadPart(['error'=>UPLOAD_ERR_INI_SIZE],'video',$probe)['status']===413,'PHP upload-size error maps to 413');
$fixture=tempnam(sys_get_temp_dir(),'koshop-media-validation-');
try{
    $png=base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=');
    file_put_contents($fixture,$png);
    $part=['error'=>UPLOAD_ERR_OK,'name'=>'fixture.png','tmp_name'=>$fixture,'size'=>strlen($png)];
    $checked=function($path)use($fixture){return $path===$fixture;};
    // Actual production check never mistakes a normal local file for a PHP upload.
    mediaReconcileCheck(koshopValidateMediaUploadPart($part,'image')['status']===422,'Non-uploaded local file must be rejected');
    $valid=koshopValidateMediaUploadPart($part,'image',$checked);
    mediaReconcileCheck($valid['ok']&&$valid['mime']==='image/png'&&$valid['extension']==='png','Valid MIME/actual byte count is preserved');
    mediaReconcileCheck(koshopValidateMediaUploadPart(array_replace($part,['size'=>strlen($png)+1]),'image',$checked)['status']===422,'Reported/actual size mismatch fails');
    mediaReconcileCheck(koshopValidateMediaUploadPart(array_replace($part,['size'=>10485761]),'image',$probe)['status']===413,'Oversize request rejected before expensive file work');
    mediaReconcileCheck(koshopValidateMediaUploadPart($part,'video',$checked)['status']===422,'Declared video cannot masquerade as PNG');
    mediaReconcileCheck(koshopValidateMediaUploadPart($part,'thumbnail',$checked)['status']===422,'Unsupported optional thumbnail is not accepted');
}finally{@unlink($fixture);}
foreach(['api.php','public.php'] as $route){
 $source=file_get_contents($lhcRoot.'/modules/lhkoshopchat/'.$route);
 $check=strpos($source,'koshopValidateMediaUploadPart($_FILES[\'file\']');
 $hash=strpos($source,"hash_file('sha256',", $check);
 $manifest=strpos($source,'koshopRegisterMediaUpload(', $check);
 mediaReconcileCheck($check!==false&&$hash>$check&&$manifest>$hash,'Actual '.$route.' validates before hashing and manifest creation');
 $move=strpos($source,'move_uploaded_file(', $manifest);
 $sync=strpos($source,'koshopSyncStoredMediaUpload(', $move);
 $persist=strpos($source,$route==='api.php'?'koshopAutoAcceptChat(':'koshopPersistPublicMediaUpload(', $move);
 mediaReconcileCheck($move>$manifest&&$sync>$move&&$persist>$sync,
     'Actual '.$route.' must sync moved media bytes before committing the message');
 mediaReconcileCheck(strpos(substr($source,$sync,$persist-$sync),"(int)\$f['size']")!==false,
     'Actual '.$route.' supplies validated primary byte length to storage confirmation');

}
echo "PASS multipart shape, actual uploaded file/size/MIME and controlled failure before durable manifest.\n";

// Actual temporary file sync, invalid path rejection, and a fault on the
// optional thumbnail demonstrate that sync failure cannot be mistaken for
// confirmed storage before either route enters its message-persistence step.
$syncDir=sys_get_temp_dir().'/koshop-media-sync-'.bin2hex(random_bytes(8));mkdir($syncDir,0700);
try{
    $primary=str_repeat('a',40).'.mp4';$thumb=str_repeat('b',40).'.jpg';
    $syncDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $syncDb->exec('CREATE TABLE lh_koshop_media_uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT UNIQUE,chat_id INTEGER,request_id TEXT,file_name TEXT,thumbnail_name TEXT,state INTEGER,created_at INTEGER,updated_at INTEGER)');
    $syncId=koshopRegisterMediaUpload($syncDb,7,'payload-sync-failure',$primary,$thumb,1000,$syncDir);
    file_put_contents($syncDir.'/'.$primary,'fixture-video');file_put_contents($syncDir.'/'.$thumb,'fixture-thumb');
    koshopSyncStoredMediaUpload($syncDir,$primary,$thumb);
    mediaReconcileCheck(file_get_contents($syncDir.'/'.$primary)==='fixture-video','File sync preserves primary bytes');
    koshopSyncStoredMediaUpload($syncDir,$primary,$thumb,strlen('fixture-video'),strlen('fixture-thumb'));
    foreach(array(
        array(strlen('fixture-video')+1,strlen('fixture-thumb')),
        array(strlen('fixture-video'),strlen('fixture-thumb')+1),
    ) as $expected){
        $failed=false;
        try{koshopSyncStoredMediaUpload($syncDir,$primary,$thumb,$expected[0],$expected[1]);}catch(RuntimeException $e){$failed=true;}
        mediaReconcileCheck($failed,'Stored media byte length must match the validated primary and thumbnail before commit');
    }

    $sizeFaultSource=file_get_contents($lhcRoot.'/modules/lhkoshopchat/media-upload-reconciliation.php');
    eval('namespace KoshopMediaSizeChangesDuringSync; use \PDO; use \RuntimeException; use \Throwable; '
        . 'function fsync($handle){$synced=\fsync($handle);$uri=\stream_get_meta_data($handle)["uri"]??"";if(str_ends_with($uri,".mp4"))\file_put_contents($uri,"x");return $synced;} '
        . substr($sizeFaultSource,strlen('<?php')));
    $changedSize=false;
    try { \KoshopMediaSizeChangesDuringSync\koshopSyncStoredMediaUpload($syncDir,$primary,$thumb,strlen('fixture-video'),strlen('fixture-thumb')); }
    catch(RuntimeException $e) { $changedSize=true; }
    mediaReconcileCheck($changedSize,'A stored primary file changing size during physical sync must not be reported durable');
    file_put_contents($syncDir.'/'.$primary,'fixture-video');
    foreach (array('missing.jpg','../fixture.jpg',str_repeat('c',40).'.png') as $invalid) {
        $failed=false;
        try{koshopSyncStoredMediaUpload($syncDir,$invalid);}catch(RuntimeException $e){$failed=true;}
        mediaReconcileCheck($failed,'Invalid/missing media paths cannot be confirmed durable');
    }
    if (PHP_OS_FAMILY!=='Windows') {
        $symlink=str_repeat('d',40).'.jpg';
        symlink($syncDir.'/'.$thumb,$syncDir.'/'.$symlink);
        $failed=false;try{koshopSyncStoredMediaUpload($syncDir,$symlink);}catch(RuntimeException $e){$failed=true;}
        mediaReconcileCheck($failed,'Symlink must not be synced as a manifest-owned media file');
        unlink($syncDir.'/'.$symlink);
    }
    $mediaSource=file_get_contents($lhcRoot.'/modules/lhkoshopchat/media-upload-reconciliation.php');
    eval('namespace KoshopMediaPayloadSyncFailure; use \PDO; use \RuntimeException; use \Throwable; '
        . 'function fsync($handle){$uri=\stream_get_meta_data($handle)["uri"]??"";if(str_ends_with($uri,".jpg"))return false;return \fsync($handle);} '
        . substr($mediaSource,strlen('<?php')));
    $failed=false;
    try{\KoshopMediaPayloadSyncFailure\koshopSyncStoredMediaUpload($syncDir,$primary,$thumb);}catch(RuntimeException $e){$failed=true;}
    mediaReconcileCheck($failed,'Thumbnail physical sync failure cannot be reported as durable media');
    mediaReconcileCheck(is_file($syncDir.'/'.$primary)&&is_file($syncDir.'/'.$thumb),'Sync failure itself does not delete guarded files; existing recovery owns deletion');
    mediaReconcileCheck(koshopMediaUploadState($syncDb,$syncId)===0,'Sync failure cannot attach the upload manifest');
    mediaReconcileCheck(koshopRecoverFailedMediaUpload($syncDb,$syncDir,$syncId),'Verified pending upload can recover after a physical sync failure');
    mediaReconcileCheck(koshopMediaUploadState($syncDb,$syncId)===null&&!file_exists($syncDir.'/'.$primary)&&!file_exists($syncDir.'/'.$thumb),'Recovery removes only the guarded failed payload and manifest');
}finally{
    foreach(glob($syncDir.'/{,.}*',GLOB_BRACE)?:array() as $path)if(is_file($path)||is_link($path))@unlink($path);
    rmdir($syncDir);
}
echo "PASS media payload physical sync and route commit ordering.\n";


class MediaRegisterFaultDb extends PDO {
    public string $fault='';
    public function __construct($dsn='sqlite::memory:',$username=null,$password=null){
        parent::__construct($dsn,$username,$password,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[MediaRegisterFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]): PDOStatement|false {
        if($this->fault==='prepare-false'&&str_starts_with($query,'INSERT INTO lh_koshop_media_uploads'))return false;
        if(in_array($this->fault,['unknown-committed','unknown-absent'],true)&&str_starts_with($query,'SELECT upload_id FROM lh_koshop_media_uploads'))return false;
        return parent::prepare($query,$options);
    }
}
class MediaRegisterFaultStatement extends PDOStatement {
    protected function __construct(private MediaRegisterFaultDb $db){}
    public function execute(?array $params=null): bool {
        if(str_starts_with($this->queryString,'INSERT INTO lh_koshop_media_uploads')){
            if(in_array($this->db->fault,['execute-false','unknown-absent'],true))return false;
            if($this->db->fault==='committed-false'){parent::execute($params);return false;}
            if($this->db->fault==='unknown-committed'){parent::execute($params);throw new RuntimeException('fixture lost insert acknowledgment');}
        }
        return parent::execute($params);
    }
}
function verifyMediaRegisterFaults(MediaRegisterFaultDb $registerDb){
$driver=$registerDb->getAttribute(PDO::ATTR_DRIVER_NAME);
if($driver==='mysql'){
    $registerDb->exec('CREATE TEMPORARY TABLE lh_koshop_media_uploads(id BIGINT PRIMARY KEY AUTO_INCREMENT,upload_id VARCHAR(32) NOT NULL UNIQUE,chat_id BIGINT NOT NULL,request_id VARCHAR(128) NOT NULL,file_name VARCHAR(255) NOT NULL,thumbnail_name VARCHAR(255),state INTEGER NOT NULL DEFAULT 0,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB');
}else{
    $registerDb->exec('CREATE TABLE lh_koshop_media_uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT NOT NULL UNIQUE,chat_id INTEGER NOT NULL,request_id TEXT NOT NULL,file_name TEXT NOT NULL,thumbnail_name TEXT,state INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
}
$registerDir=sys_get_temp_dir().'/koshop-media-register-fault-'.bin2hex(random_bytes(6));mkdir($registerDir,0700,true);
try{
    $name=str_repeat('e',40).'.jpg';
    $registerDb->beginTransaction();
    $rejected=false;
    try{koshopRegisterMediaUpload($registerDb,7,'caller-transaction-fixture',$name,null,1000,$registerDir);}
    catch(RuntimeException $e){$rejected=true;}
    mediaReconcileCheck($rejected&&$registerDb->inTransaction()&&count(glob($registerDir.'/.koshop-media-*.guard')?:[])===0,'Caller-owned transaction cannot register a durable manifest or guard');
    $registerDb->rollBack();
    foreach(['prepare-false','execute-false','committed-false','unknown-committed','unknown-absent'] as $fault){
        $registerDb->fault=$fault;$rejected=false;
        try{koshopRegisterMediaUpload($registerDb,7,'failed-insert-fixture',$name,null,1000,$registerDir);}
        catch(RuntimeException $e){$rejected=true;}
        mediaReconcileCheck($rejected,'Unconfirmed manifest insert must not return upload id: '.$fault);
        $registerDb->fault='';
        $row=$registerDb->query('SELECT upload_id FROM lh_koshop_media_uploads LIMIT 1')->fetch(PDO::FETCH_ASSOC);
        $guards=glob($registerDir.'/.koshop-media-*.guard')?:[];
        if(in_array($fault,['committed-false','unknown-committed'],true)){
            mediaReconcileCheck(is_array($row)&&count($guards)===1&&koshopMediaUploadGuardMatches($guards[0],$row['upload_id']),'Lost insert acknowledgment retains committed manifest and matching guard');
            mediaReconcileCheck(koshopRecoverFailedMediaUpload($registerDb,$registerDir,$row['upload_id']),'Later verified recovery reclaims pending manifest');
        }elseif($fault==='unknown-absent'){
            mediaReconcileCheck($row===false&&count($guards)===1,'Unverifiable absence must preserve guard for reconciliation');
            // The fixture alone can prove no row; remove its synthetic marker.
            unlink($guards[0]);
        }else mediaReconcileCheck($row===false&&count($guards)===0,'Verified failed insert must remove its unused guard');
        mediaReconcileCheck(count(glob($registerDir.'/.koshop-media-*.guard')?:[])===0,'Fixture remains isolated after recovery');
    }
}finally{
    if($registerDb->inTransaction())$registerDb->rollBack();
    foreach(glob($registerDir.'/{,.}*',GLOB_BRACE)?:[] as $path)if(is_file($path))unlink($path);
    rmdir($registerDir);
}
echo 'PASS media manifest committed insert, false execution and lost acknowledgment guards ('.$driver.").\n";
}
verifyMediaRegisterFaults(new MediaRegisterFaultDb());
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyMediaRegisterFaults(new MediaRegisterFaultDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root'));
}

class MediaCleanupFaultDb extends PDO{
    public string $fault='';
    public function __construct($dsn='sqlite::memory:',$username=null,$password=null){
        parent::__construct($dsn,$username,$password,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[MediaCleanupFaultStatement::class,[$this]]);
    }
    public function beginTransaction():bool{
        if($this->fault==='begin-false')return false;
        return parent::beginTransaction();
    }
    public function commit():bool{
        if($this->fault==='commit-false')return false;
        if($this->fault==='committed-false'){parent::commit();return false;}
        return parent::commit();
    }
}
class MediaCleanupFaultStatement extends PDOStatement{
    protected function __construct(private MediaCleanupFaultDb $db){}
    public function execute(?array $params=null):bool{
        if($this->db->fault==='claim-false'&&str_starts_with($this->queryString,'UPDATE lh_koshop_media_uploads SET state = 2'))return false;
        if($this->db->fault==='select-false'&&str_starts_with($this->queryString,'SELECT upload_id, file_name, thumbnail_name FROM lh_koshop_media_uploads'))return false;
        if($this->db->fault==='lock-false'&&str_starts_with($this->queryString,'SELECT GET_LOCK'))return false;
        if($this->db->fault==='delete-false'&&str_starts_with($this->queryString,'DELETE FROM lh_koshop_media_uploads WHERE upload_id'))return false;
        return parent::execute($params);
    }
    public function fetchAll(int $mode=PDO::FETCH_DEFAULT,mixed ...$args):array{
        if($this->db->fault==='fetch-error'&&str_starts_with($this->queryString,'SELECT upload_id, file_name, thumbnail_name FROM lh_koshop_media_uploads'))return [];
        $rows=parent::fetchAll($mode,...$args);
        if($this->db->fault==='attach-after-selection'&&$rows&&str_starts_with($this->queryString,'SELECT upload_id, file_name, thumbnail_name FROM lh_koshop_media_uploads')){
            // Deterministically simulate the selected row losing eligibility
            // before the compare-and-claim update; do not modify other rows.
            $this->db->prepare('UPDATE lh_koshop_media_uploads SET state=1,updated_at=1001 WHERE upload_id=?')->execute([$rows[0]['upload_id']]);
        }
        return $rows;
    }
    public function errorCode():?string{
        if($this->db->fault==='fetch-error'&&str_starts_with($this->queryString,'SELECT upload_id, file_name, thumbnail_name FROM lh_koshop_media_uploads'))return 'HY000';
        return parent::errorCode();
    }
}
function verifySafeSweeperClaims($dsn,$username=null,$password=null){
    $faults=['attach-after-selection','caller-transaction','begin-false','select-false','fetch-error','claim-false','commit-false','committed-false','delete-false'];
    if(str_starts_with($dsn,'mysql:'))$faults[]='lock-false';
    foreach($faults as $fault){
        $db=new MediaCleanupFaultDb($dsn,$username,$password);
        $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
        $db->exec($driver==='mysql'
            ? 'CREATE TEMPORARY TABLE lh_koshop_media_uploads(id BIGINT PRIMARY KEY AUTO_INCREMENT,upload_id VARCHAR(32) NOT NULL UNIQUE,chat_id BIGINT NOT NULL,request_id VARCHAR(128) NOT NULL,file_name VARCHAR(255) NOT NULL,thumbnail_name VARCHAR(255),state INTEGER NOT NULL DEFAULT 0,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB'
            : 'CREATE TEMPORARY TABLE lh_koshop_media_uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT NOT NULL UNIQUE,chat_id INTEGER NOT NULL,request_id TEXT NOT NULL,file_name TEXT NOT NULL,thumbnail_name TEXT,state INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
        $dir=sys_get_temp_dir().'/koshop-sweeper-claim-'.bin2hex(random_bytes(6));mkdir($dir,0700,true);
        try{
            $name=str_repeat('e',40).'.jpg';
            $upload=koshopRegisterMediaUpload($db,7,'sweep-fault-fixture',$name,null,1000,$dir);
            file_put_contents($dir.'/'.$name,'synthetic media');
            $guard=$dir.'/'.koshopMediaUploadGuardName($upload);
            if($fault==='attach-after-selection'){
                $secondName=str_repeat('f',40).'.jpg';
                $second=koshopRegisterMediaUpload($db,7,'sweep-valid-fixture',$secondName,null,1001,$dir);
                file_put_contents($dir.'/'.$secondName,'orphan');
            }
            if($fault==='caller-transaction')$db->beginTransaction();
            $db->fault=$fault;
            if(in_array($fault,['attach-after-selection','delete-false'],true)){
                $result=koshopCleanupStaleMediaUploads($db,$dir,200000,3600,100);
                $db->fault='';
                if($fault==='attach-after-selection'){
                    mediaReconcileCheck(koshopMediaUploadState($db,$upload)===1&&is_file($dir.'/'.$name)&&is_file($guard),'Lost compare-and-claim must never delete attached media');
                    mediaReconcileCheck($result['claimed']===1&&$result['failed']===1&&$result['removed_rows']===1&&koshopMediaUploadState($db,$second)===null&&!is_file($dir.'/'.$secondName),'Other durably claimed rows remain reclaimable');
                }else{
                    mediaReconcileCheck($result['failed']===1&&koshopMediaUploadState($db,$upload)===2&&is_file($guard),'Failed row deletion retains retryable manifest and guard');
                    $retry=koshopCleanupStaleMediaUploads($db,$dir,200001,3600,100);
                    mediaReconcileCheck($retry['removed_rows']===1&&koshopMediaUploadState($db,$upload)===null,'Retry can remove verified orphan metadata');
                }
            }else{
                $failed=false;
                try{koshopCleanupStaleMediaUploads($db,$dir,200000,3600,100);}catch(RuntimeException $e){$failed=true;}
                mediaReconcileCheck($failed&&is_file($dir.'/'.$name)&&is_file($guard),'Unconfirmed claim transaction must leave both files untouched: '.$fault);
                $db->fault='';
                if($fault==='caller-transaction'){
                    mediaReconcileCheck($db->inTransaction(),'Cleanup must not roll back caller-owned transaction');
                    $db->rollBack();
                }else mediaReconcileCheck(!$db->inTransaction(),'Cleanup rolls back only its own transaction');
                $expected=$fault==='committed-false'?2:0;
                mediaReconcileCheck(koshopMediaUploadState($db,$upload)===$expected,'Claim DB state must reflect actual commit only');
                $retry=koshopCleanupStaleMediaUploads($db,$dir,200001,3600,100);
                mediaReconcileCheck($retry['removed_rows']===1&&!is_file($dir.'/'.$name)&&!file_exists($guard),'Next verified attempt cleans orphan normally');
            }
        }finally{
            $db->fault='';if($db->inTransaction())$db->rollBack();
            foreach(glob($dir.'/{,.}*',GLOB_BRACE)?:[] as $path)if(is_file($path))unlink($path);
            rmdir($dir);
        }
    }
    echo 'PASS sweeper deletes only durably claimed pending rows, preserves attached files and retries failures ('.$driver.").\n";
}
verifySafeSweeperClaims('sqlite::memory:');
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1')verifySafeSweeperClaims('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root');

class AttachedPurgeFaultDb extends PDO{
    public string $fault='';
    public function __construct($dsn,$username=null,$password=null){
        parent::__construct($dsn,$username,$password,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[AttachedPurgeFaultStatement::class,[$this]]);
    }
    public function beginTransaction():bool{
        if($this->fault==='begin-false')return false;
        return parent::beginTransaction();
    }
    public function commit():bool{
        if($this->fault==='commit-false')return false;
        if($this->fault==='committed-false'){parent::commit();return false;}
        return parent::commit();
    }
}
class AttachedPurgeFaultStatement extends PDOStatement{
    protected function __construct(private AttachedPurgeFaultDb $db){}
    public function execute(?array $params=null):bool{
        $sql=$this->queryString;$fault=$this->db->fault;
        if($fault==='lock-false'&&str_starts_with($sql,'SELECT GET_LOCK'))return false;
        if($fault==='cursor-read-false'&&str_starts_with($sql,'SELECT `value`, `type`, `hidden`, `explain`'))return false;
        if($fault==='selection-false'&&str_starts_with($sql,'SELECT id, upload_id, updated_at FROM lh_koshop_media_uploads'))return false;
        if($fault==='delete-false'&&str_starts_with($sql,'DELETE FROM lh_koshop_media_uploads WHERE state = 1'))return false;
        if($fault==='cursor-insert-false'&&str_starts_with($sql,'INSERT INTO lh_chat_config'))return false;
        if($fault==='cursor-update-false'&&str_starts_with($sql,'UPDATE lh_chat_config SET `value`'))return false;
        return parent::execute($params);
    }
}
function verifyAttachedPurgeTransactionFailures($dsn,$username=null,$password=null){
    $faults=['commit-false','committed-false','caller-transaction','begin-false','cursor-read-false','selection-false','delete-false','cursor-insert-false','cursor-update-false'];
    if(str_starts_with($dsn,'mysql:'))$faults[]='lock-false';
    foreach($faults as $fault){
        $db=new AttachedPurgeFaultDb($dsn,$username,$password);$driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
        $db->exec($driver==='mysql'
            ? 'CREATE TEMPORARY TABLE lh_koshop_media_uploads(id BIGINT PRIMARY KEY AUTO_INCREMENT,upload_id VARCHAR(32) NOT NULL UNIQUE,chat_id BIGINT NOT NULL,request_id VARCHAR(128) NOT NULL,file_name VARCHAR(255) NOT NULL,thumbnail_name VARCHAR(255),state INTEGER NOT NULL DEFAULT 0,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB'
            : 'CREATE TEMPORARY TABLE lh_koshop_media_uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT NOT NULL UNIQUE,chat_id INTEGER NOT NULL,request_id TEXT NOT NULL,file_name TEXT NOT NULL,thumbnail_name TEXT,state INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
        $db->exec($driver==='mysql'
            ? 'CREATE TEMPORARY TABLE lh_chat_config (`identifier` VARCHAR(50) PRIMARY KEY,`value` TEXT NOT NULL,`type` INTEGER NOT NULL,`hidden` INTEGER NOT NULL,`explain` VARCHAR(250) NOT NULL) ENGINE=InnoDB'
            : 'CREATE TEMPORARY TABLE lh_chat_config (`identifier` TEXT PRIMARY KEY,`value` TEXT NOT NULL,`type` INTEGER NOT NULL,`hidden` INTEGER NOT NULL,`explain` TEXT NOT NULL)');
        $dir=sys_get_temp_dir().'/koshop-attached-purge-fault-'.bin2hex(random_bytes(6));mkdir($dir,0700,true);
        try{
            $file=str_repeat('a',40).'.jpg';
            $id=koshopRegisterMediaUpload($db,7,'purge-fault-fixture',$file,null,1000,$dir);
            koshopMarkMediaUploadAttached($db,$id,1001);
            file_put_contents($dir.'/'.$file,'attached synthetic media');
            $guard=$dir.'/'.koshopMediaUploadGuardName($id);
            if($fault==='cursor-update-false'){
                $db->prepare('INSERT INTO lh_chat_config (`identifier`,`value`,`type`,`hidden`,`explain`) VALUES(?,?,0,1,?)')->execute([KOSHOP_ATTACHED_PURGE_CURSOR_KEY,'null',KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN]);
            }
            if($fault==='caller-transaction')$db->beginTransaction();
            $db->fault=$fault;$failed=false;
            try{koshopPurgeAttachedMediaUploadMetadata($db,$dir,200000,86400,1,true);}catch(RuntimeException $e){$failed=true;}
            mediaReconcileCheck($failed&&is_file($dir.'/'.$file),'Unconfirmed metadata purge cannot report success or remove media: '.$fault);
            if(in_array($fault,['caller-transaction','begin-false','cursor-read-false','selection-false','lock-false'],true))
                mediaReconcileCheck(is_file($guard),'Failure before verified selection must preserve guard');
            $db->fault='';
            if($fault==='caller-transaction'){
                mediaReconcileCheck($db->inTransaction(),'Attached purge must not roll back caller transaction');
                $db->rollBack();
            }else mediaReconcileCheck(!$db->inTransaction(),'Purge rolls back only its own transaction');
            $expected=$fault==='committed-false'?null:1;
            mediaReconcileCheck(koshopMediaUploadState($db,$id)===$expected,'Attached metadata reflects actual durable commit');
            $cursorRows=(int)$db->query('SELECT COUNT(*) FROM lh_chat_config')->fetchColumn();
            mediaReconcileCheck($cursorRows===($fault==='committed-false'||$fault==='cursor-update-false'?1:0),'Checkpoint cannot advance on rolled-back purge');
            $retry=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200001,86400,1,true);
            mediaReconcileCheck($retry['deleted_rows']===($expected===1?1:0)&&is_file($dir.'/'.$file)&&koshopMediaUploadState($db,$id)===null,'Verified retry only purges metadata');
            // No-row passes may legitimately write the existing null cursor.
            $empty=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200002,86400,1,true);
            $emptyAgain=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200003,86400,1,true);
            mediaReconcileCheck($empty['deleted_rows']===0&&$emptyAgain['deleted_rows']===0&&is_file($dir.'/'.$file),'Unchanged cursor is confirmed without deleting attached content');
        }finally{
            $db->fault='';if($db->inTransaction())$db->rollBack();
            foreach(glob($dir.'/{,.}*',GLOB_BRACE)?:[] as $path)if(is_file($path))unlink($path);
            rmdir($dir);
        }
    }
    echo 'PASS attached metadata purge commit and cursor failure boundaries ('.$driver.").\n";
}
verifyAttachedPurgeTransactionFailures('sqlite::memory:');
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1')verifyAttachedPurgeTransactionFailures('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root');

// The actual error class distinguishes storage/physical sync from database
// manifest errors; neither buyer nor seller response may disclose raw causes.
$missingDir=sys_get_temp_dir().'/koshop-no-media-'.bin2hex(random_bytes(8));
$typed=null;
try{koshopRegisterMediaUpload(new PDO('sqlite::memory:'),7,'storage-unavailable',str_repeat('f',40).'.jpg',null,1000,$missingDir);}
catch(Throwable $e){$typed=$e;}
mediaReconcileCheck($typed instanceof KoshopMediaStorageException,'Storage directory failure must be typed separately from database migration');
$storageLog=tempnam(sys_get_temp_dir(),'koshop-media-storage-log-');
$previousLog=ini_get('error_log');
try {
    ini_set('error_log',$storageLog);
    $privateStorage=koshopMediaUploadFailure(new KoshopMediaStorageException('PRIVATE_STORAGE_FIXTURE'),true);
    $diagnostic=file_get_contents($storageLog);
    mediaReconcileCheck($privateStorage['status']===503&&strpos($privateStorage['message'],'PRIVATE_STORAGE_FIXTURE')===false,
        'Storage failure must remain a safe retryable response');
    mediaReconcileCheck(strpos($diagnostic,'Media upload storage unavailable')!==false&&strpos($diagnostic,'PRIVATE_STORAGE_FIXTURE')===false,
        'Storage failure diagnostic must not disclose raw exception details');
} finally {
    ini_set('error_log',$previousLog);
    unlink($storageLog);
}
$storageSeller=koshopMediaUploadFailure($typed,true);
$storageBuyer=koshopMediaUploadFailure($typed,false);
$dbFailure=koshopMediaUploadFailure(new RuntimeException('private fixture database host or path'),true);
mediaReconcileCheck($storageSeller['status']===503&&strpos($storageSeller['message'],'上传目录')!==false&&strpos($storageSeller['message'],'数据库')===false,
    'Seller storage failure must not misdiagnose a DB migration');
mediaReconcileCheck($storageBuyer['status']===503&&strpos($storageBuyer['message'],'上传目录')===false,'Buyer receives a safe retryable storage message');
mediaReconcileCheck($dbFailure['status']===503&&strpos($dbFailure['message'],'数据库')!==false&&strpos($dbFailure['message'],'private fixture')===false,
    'Manifest failure must provide safe DB troubleshooting without raw details');
foreach(['api.php','public.php'] as $route){
    $source=file_get_contents($lhcRoot.'/modules/lhkoshopchat/'.$route);
    $manifest=strpos($source,'koshopRegisterMediaUpload(');
    $sync=strpos($source,'koshopSyncStoredMediaUpload(',$manifest);
    $registrationFailure=strpos($source,'koshopMediaUploadFailure($e,',$manifest);
    mediaReconcileCheck($registrationFailure!==false&&$registrationFailure<$sync&&strpos($source,'koshopMediaUploadFailure($e,',$sync)!==false,
        'Actual '.$route.' maps manifest and payload-storage failures to safe 503 responses');
}
echo "PASS media storage and manifest failure classification.\n";

// Unlink is not a durable directory update. A failed directory sync must
// retain pending recovery metadata instead of making an orphan untraceable.
if (PHP_OS_FAMILY !== 'Windows') {
    $syncSource=file_get_contents($lhcRoot.'/modules/lhkoshopchat/media-upload-reconciliation.php');
    eval('namespace KoshopCleanupDirectorySyncFailure; use \\PDO; use \\RuntimeException; use \\Throwable; function fsync($handle){return false;} '.substr($syncSource,strlen('<?php')));
    $db=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $db->exec('CREATE TABLE lh_koshop_media_uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT UNIQUE,chat_id INTEGER,request_id TEXT,file_name TEXT,thumbnail_name TEXT,state INTEGER,created_at INTEGER,updated_at INTEGER)');
    $dir=sys_get_temp_dir().'/koshop-media-delete-sync-'.bin2hex(random_bytes(8));mkdir($dir,0700);
    try {
        $name=str_repeat('a',40).'.mp4';
        $id=koshopRegisterMediaUpload($db,7,'cleanup-sync-failure',$name,null,1000,$dir);
        file_put_contents($dir.'/'.$name,'orphan');
        $guard=$dir.'/'.koshopMediaUploadGuardName($id);
        $failed=\KoshopCleanupDirectorySyncFailure\koshopCleanupStaleMediaUploads($db,$dir,200000,3600,100);
        mediaReconcileCheck($failed['claimed']===1&&$failed['removed_rows']===0&&$failed['failed']===1,
            'Unconfirmed payload directory sync must preserve the claimed manifest');
        mediaReconcileCheck(koshopMediaUploadState($db,$id)===2&&is_file($guard)&&!file_exists($dir.'/'.$name),
            'Missing payload after an unconfirmed unlink remains traceable through its guard');
        $retry=koshopCleanupStaleMediaUploads($db,$dir,200001,3600,100);
        mediaReconcileCheck($retry['removed_rows']===1&&koshopMediaUploadState($db,$id)===null,
            'Retry must confirm directory sync even when payload is already absent');

        $attached=str_repeat('b',40).'.jpg';
        $attachedId=koshopRegisterMediaUpload($db,7,'attached-guard-sync-failure',$attached,null,1000,$dir);
        file_put_contents($dir.'/'.$attached,'attached');
        koshopMarkMediaUploadAttached($db,$attachedId,1001);
        $attachedGuard=$dir.'/'.koshopMediaUploadGuardName($attachedId);
        $failedPurge=\KoshopCleanupDirectorySyncFailure\koshopPurgeAttachedMediaUploadMetadata($db,$dir,200000,86400,100);
        mediaReconcileCheck($failedPurge['deleted_rows']===0&&$failedPurge['failed']===1,
            'Failed guard directory sync must preserve attached retention metadata');
        mediaReconcileCheck(koshopMediaUploadState($db,$attachedId)===1&&is_file($dir.'/'.$attached)&&!file_exists($attachedGuard),
            'Attached media remains intact regardless of guard sync result');
        $retryPurge=koshopPurgeAttachedMediaUploadMetadata($db,$dir,200001,86400,100);
        mediaReconcileCheck($retryPurge['deleted_rows']===1&&is_file($dir.'/'.$attached),
            'Later confirmed absent-guard sync permits metadata purge without deleting media');
    } finally {
        foreach(glob($dir.'/{,.}*',GLOB_BRACE)?:array() as $path)if(is_file($path))unlink($path);
        rmdir($dir);
    }
    echo "PASS media cleanup directory sync authority and attached retention retry.\n";
}
