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
            throw new PDOException('simulated unavailable manifest state');
        }
    };
    mediaReconcileCheck(!koshopRecoverFailedMediaUpload($unreachableDb, $dir, $ambiguousId), 'An unavailable database must defer media recovery');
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
