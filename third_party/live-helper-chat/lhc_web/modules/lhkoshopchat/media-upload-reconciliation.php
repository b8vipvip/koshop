<?php

/**
 * Durable upload manifest for seller media.
 *
 * A pending row is committed before moving any file. The message insert and
 * transition to state=1 are then committed in the same LHC PDO transaction.
 * A hard process death therefore leaves a reclaimable state=0 row instead of
 * an untracked file. State=2 is a resumable cleanup claim.
 */

/**
 * Cron must receive an explicit upload path from its service environment.
 * Unlike request workers, it must never silently use an application fallback:
 * that can point at a different mount from PHP-FPM and strand manifests.
 */
class KoshopMediaStorageException extends RuntimeException {}

/** Safe error contract: storage problems are not evidence of a missing DB migration. */
function koshopMediaUploadFailure(Throwable $error, $seller)
{
    $storage = $error instanceof KoshopMediaStorageException;
    if ($storage) {
        error_log('[koshopchat] Media upload storage unavailable: ' . $error->getMessage());
        return array('status'=>503,'message'=>$seller
            ? '媒体存储暂不可用，请检查上传目录及磁盘状态。'
            : '媒体上传暂不可用，请稍后重试。');
    }
    // Do not return or log raw SQL errors, filesystem paths, or credentials.
    $code = (string)$error->getCode();
    $state = preg_match('/^[A-Z0-9]{5}$/D',$code)===1 ? $code : 'unknown';
    error_log('[koshopchat] Media upload manifest unavailable; SQLSTATE=' . $state);
    return array('status'=>503,'message'=>$seller
        ? '媒体上传状态存储暂不可用，请检查 LHC 数据库迁移及连接。'
        : '媒体上传暂不可用，请稍后重试。');
}

function koshopResolveConfiguredMediaUploadDirectory($configuredDirectory = null)
{
    if ($configuredDirectory === null) $configuredDirectory = getenv('KOSHOP_UPLOAD_DIR');
    if (!is_string($configuredDirectory) || trim($configuredDirectory) === '') {
        throw new RuntimeException('KOSHOP_UPLOAD_DIR must be explicitly configured for media reconciliation');
    }
    $directory = realpath(trim($configuredDirectory));
    if ($directory === false || !is_dir($directory)) {
        throw new RuntimeException('Configured KOSHOP_UPLOAD_DIR is unavailable');
    }
    return $directory;
}

function koshopMediaUploadGuardName($uploadId)
{
    return '.koshop-media-' . (string)$uploadId . '.guard';
}

function koshopSyncMediaDirectory($directory, $failureMessage)
{
    // Windows PHP streams do not expose directory fsync. Linux deployments
    // must sync the directory entry in addition to individual file contents.
    if (PHP_OS_FAMILY === 'Windows') return;
    $handle = @fopen($directory, 'r');
    if ($handle === false) throw new KoshopMediaStorageException($failureMessage);
    try {
        if (!@fsync($handle)) throw new KoshopMediaStorageException($failureMessage);
    } finally {
        fclose($handle);
    }
}

/**
 * Confirm the moved primary media and any successfully moved thumbnail
 * before message persistence. A failure must be handled by the existing
 * manifest recovery path; this function never deletes or rewrites data.
 */
function koshopSyncStoredMediaUpload($uploadDir, $fileName, $thumbnailName = null, $expectedFileBytes = null, $expectedThumbnailBytes = null)
{
    $directory = is_string($uploadDir) && is_dir($uploadDir) ? realpath($uploadDir) : false;
    if ($directory === false) throw new KoshopMediaStorageException('Unable to persist uploaded media directory');
    if (!koshopSafeMediaUploadFilename($fileName)) throw new KoshopMediaStorageException('Invalid stored media filename');
    foreach (array(array($fileName,$expectedFileBytes),array($thumbnailName,$expectedThumbnailBytes)) as $part) {
        list($name,$expectedBytes) = $part;
        if ($name === null) {
            if ($expectedBytes !== null) throw new KoshopMediaStorageException('Unexpected absent stored media file');
            continue;
        }
        if ($expectedBytes !== null && (!is_int($expectedBytes) || $expectedBytes < 1))
            throw new KoshopMediaStorageException('Invalid expected stored media byte length');
        if (!koshopSafeMediaUploadFilename($name)) throw new KoshopMediaStorageException('Invalid stored media filename');
        $path = $directory . DIRECTORY_SEPARATOR . $name;
        clearstatcache(true, $path);
        if (is_link($path) || !is_file($path)) throw new KoshopMediaStorageException('Stored media file is unavailable');
        $handle = @fopen($path, 'rb');
        if ($handle === false) throw new KoshopMediaStorageException('Unable to open stored media file for sync');
        try {
            $opened = fstat($handle);
            clearstatcache(true, $path);
            $current = @lstat($path);
            if (!is_array($opened) || !is_array($current)
                || ($opened['mode'] & 0170000) !== 0100000 || ($current['mode'] & 0170000) !== 0100000
                || $opened['dev'] !== $current['dev'] || $opened['ino'] !== $current['ino']
                || $opened['size'] <= 0 || $opened['size'] !== $current['size']
                || ($expectedBytes !== null && $opened['size'] !== $expectedBytes) || !@fsync($handle)) {
                throw new KoshopMediaStorageException('Unable to persist uploaded media file');
            }
            $confirmed = fstat($handle);
            if (!is_array($confirmed) || $confirmed['size'] !== $opened['size'])
                throw new KoshopMediaStorageException('Stored media byte length changed during sync');
        } finally {
            fclose($handle);
        }
    }
    koshopSyncMediaDirectory($directory, 'Unable to persist uploaded media directory');
}

function koshopRegisterMediaUpload(PDO $db, $chatId, $requestId, $fileName, $thumbnailName = null, $now = null, $uploadDir = null)
{
    // A manifest must be durable before caller moves any uploaded files.
    // Never create a guard or insert into a caller-owned transaction.
    if ($db->inTransaction()) throw new RuntimeException('Media manifest requires an independent committed insert');
    $now = $now === null ? time() : (int)$now;
    $uploadId = bin2hex(random_bytes(16));
    $directory = is_string($uploadDir) && is_dir($uploadDir) ? realpath($uploadDir) : false;
    if ($directory === false) throw new KoshopMediaStorageException('Media upload storage directory is unavailable');
    $guardPath = $directory . DIRECTORY_SEPARATOR . koshopMediaUploadGuardName($uploadId);
    $guardHandle = @fopen($guardPath, 'x');
    if ($guardHandle === false) throw new KoshopMediaStorageException('Unable to create media upload storage guard');
    try {
        $guardContents = 'koshop-media-upload:' . $uploadId . "\\n";
        // A short write or failed physical sync is a failure. The manifest
        // commits independently before media is moved, so its storage guard
        // must reach durable storage first (not merely PHP's buffered stream).
        if (fwrite($guardHandle, $guardContents) !== strlen($guardContents) || !fflush($guardHandle) || !@fsync($guardHandle)) {
            throw new KoshopMediaStorageException('Unable to persist media upload storage guard');
        }
        if (!fclose($guardHandle)) throw new KoshopMediaStorageException('Unable to persist media upload storage guard');
        // On the Linux deployment, sync the directory entry as well as the
        // bytes. File fsync alone does not make a newly created name durable.
        // Windows does not expose directory fsync through PHP's file stream.
        koshopSyncMediaDirectory($directory, 'Unable to persist media upload storage guard directory');
    } catch (Throwable $e) {
        if (is_resource($guardHandle)) fclose($guardHandle);
        @unlink($guardPath);
        throw $e;
    }
    $insertAttempted = false;
    try {
        $stmt = $db->prepare(
            'INSERT INTO lh_koshop_media_uploads ' .
            '(upload_id, chat_id, request_id, file_name, thumbnail_name, state, created_at, updated_at) ' .
            'VALUES (:upload_id, :chat_id, :request_id, :file_name, :thumbnail_name, 0, :created_at, :updated_at)'
        );
        if ($stmt === false) throw new RuntimeException('Unable to prepare media upload manifest');
        $insertAttempted = true;
        if ($stmt->execute(array(
            ':upload_id' => $uploadId,
            ':chat_id' => (int)$chatId,
            ':request_id' => (string)$requestId,
            ':file_name' => (string)$fileName,
            ':thumbnail_name' => $thumbnailName !== null ? (string)$thumbnailName : null,
            ':created_at' => $now,
            ':updated_at' => $now,
        )) !== true || $stmt->rowCount() !== 1 || $db->inTransaction()) {
            throw new RuntimeException('Media upload manifest insert was not confirmed durable');
        }
    } catch (Throwable $e) {
        // Preparation failure did not attempt an insert. Once execute was
        // attempted, a lost acknowledgment is ambiguous: keep the guard
        // unless a successful authoritative lookup proves no row exists.
        $removeGuard = !$insertAttempted;
        if ($insertAttempted) {
            try {
                if (!$db->inTransaction()) {
                    $lookup = $db->prepare('SELECT upload_id FROM lh_koshop_media_uploads WHERE upload_id = ? LIMIT 1');
                    if ($lookup !== false && $lookup->execute(array($uploadId)) === true) {
                        $row = $lookup->fetch(PDO::FETCH_ASSOC);
                        $removeGuard = $row === false && $lookup->errorCode() === '00000';
                    }
                }
            } catch (Throwable $lookupError) {
                // Retain the guard and any committed row for later recovery.
            }
        }
        if ($removeGuard) {
            if (!koshopRemoveMediaUploadGuard($directory, $uploadId))
                error_log('[koshopchat] Failed media manifest guard cleanup deferred: ' . $uploadId);
        } else {
            error_log('[koshopchat] Media manifest insert unconfirmed; guard retained: ' . $uploadId);
        }
        throw $e;
    }
    return $uploadId;
}

function koshopMediaUploadState(PDO $db, $uploadId)
{
    $stmt = $db->prepare('SELECT state FROM lh_koshop_media_uploads WHERE upload_id = ? LIMIT 1');
    $stmt->execute(array((string)$uploadId));
    $state = $stmt->fetchColumn();
    return $state === false ? null : (int)$state;
}

function koshopMarkMediaUploadAttached(PDO $db, $uploadId, $now = null)
{
    $stmt = $db->prepare(
        'UPDATE lh_koshop_media_uploads SET state = 1, updated_at = ? ' .
        'WHERE upload_id = ? AND state = 0'
    );
    $stmt->execute(array($now === null ? time() : (int)$now, (string)$uploadId));
    if ($stmt->rowCount() !== 1) {
        throw new RuntimeException('Media upload manifest is no longer pending');
    }
}

function koshopRemoveMediaUploadGuard($uploadDir, $uploadId)
{
    // The post-commit path must remove only its own verified guard just as
    // the retention sweeper does. A missing guard is already resolved.
    return koshopRemoveAttachedMediaUploadGuard($uploadDir, $uploadId);
}
function koshopMediaUploadGuardMatches($path,$uploadId)
{
    $expected='koshop-media-upload:' . $uploadId . "\\n";
    clearstatcache(true,$path);
    return !is_link($path) && is_file($path)
        && @file_get_contents($path,false,null,0,strlen($expected)+1)===$expected;
}

function koshopDeleteMediaUploadManifest(PDO $db, $uploadId, $uploadDir = null)
{
    $stmt = $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id = ? AND state IN (0, 2)');
    if ($stmt === false || $stmt->execute(array((string)$uploadId)) !== true) return 0;
    $deleted = $stmt->rowCount();
    if ($deleted === 1 && is_string($uploadDir) && is_dir($uploadDir)) {
        $directory = realpath($uploadDir);
        if ($directory === false || !koshopRemoveMediaUploadGuard($directory, $uploadId)) {
            error_log('[koshopchat] Deleted media manifest guard could not be verified/removed: ' . $uploadId);
        }
    }
    return $deleted;
}

function koshopSafeMediaUploadFilename($name)
{
    return is_string($name)
        && preg_match('/\\A[a-f0-9]{40}\\.(?:jpg|png|gif|webp|mp4|webm|mov)\\z/D', $name) === 1;
}


/**
 * Remove only files protected by the manifest's same-directory guard.
 * Missing files are harmless on a retry; a symlink, directory or failed
 * unlink must leave the manifest available for a later recovery attempt.
 */
function koshopRemoveGuardedMediaFiles($directory, $row)
{
    $result = array('safe' => false, 'removed_files' => 0);
    if (!is_string($directory) || !is_dir($directory)
        || preg_match('/\\A[a-f0-9]{32}\\z/D', (string)$row['upload_id']) !== 1) return $result;
    $guardPath = $directory . DIRECTORY_SEPARATOR . koshopMediaUploadGuardName($row['upload_id']);
    if (!koshopMediaUploadGuardMatches($guardPath,$row['upload_id'])) return $result;

    $paths = array();
    foreach (array($row['file_name'], $row['thumbnail_name']) as $name) {
        if ($name === null || $name === '') continue;
        if (!koshopSafeMediaUploadFilename($name)) return $result;
        $path = $directory . DIRECTORY_SEPARATOR . $name;
        clearstatcache(true, $path);
        if (is_link($path) || (file_exists($path) && !is_file($path))) return $result;
        $paths[] = $path;
    }
    foreach ($paths as $path) {
        clearstatcache(true, $path);
        if (is_link($path) || (file_exists($path) && !is_file($path))) return $result;
        if (is_file($path)) {
            if (!@unlink($path)) return $result;
            $result['removed_files']++;
        }
    }
    // A successful unlink can still be lost on power interruption. Before
    // allowing the database manifest to be deleted, confirm directory
    // durability, including retries where the payload is already absent.
    try {
        koshopSyncMediaDirectory($directory, 'Unable to persist media cleanup directory');
    } catch (Throwable $e) {
        error_log('[koshopchat] Media cleanup directory sync unavailable; manifest retained');
        return $result;
    }
    $result['safe'] = true;
    return $result;
}

/**
 * Best-effort recovery after a send exception. An exception from commit does
 * not prove rollback: if the database cannot prove the manifest is pending,
 * leave its files and guard alone. Cron can retry a verified orphan later.
 */
function koshopRecoverFailedMediaUpload(PDO $db, $uploadDir, $uploadId)
{
    $locked = false;
    $lockName = 'koshop_media_upload_cleanup';
    try {
        if ($db->inTransaction()) return false;
        // Coordinate with the sweeper before touching shared storage. No
        // wait on the request path; cron can recover a deferred orphan.
        if ($db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql') {
            $lock = $db->prepare('SELECT GET_LOCK(?, 0)');
            if ($lock === false || $lock->execute(array($lockName)) !== true) return false;
            $locked = (int)$lock->fetchColumn() === 1;
            if (!$locked) return false;
        }
        $stmt = $db->prepare('SELECT upload_id, file_name, thumbnail_name, state FROM lh_koshop_media_uploads WHERE upload_id = ? LIMIT 1');
        if ($stmt === false || $stmt->execute(array((string)$uploadId)) !== true) return false;
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) return false;

        if (in_array($row['state']??null,array(1,'1'),true)) {
            return koshopRemoveMediaUploadGuard($uploadDir, $uploadId);
        }
        // A cleanup claim belongs to the sweeper, not the failed request.
        if (!in_array($row['state']??null,array(0,'0'),true)) return false;
        $directory = is_string($uploadDir) && is_dir($uploadDir) ? realpath($uploadDir) : false;
        if ($directory === false) return false;

        // A pending SELECT is not authority to delete files: attachment
        // might commit between the read and cleanup. Claim pending state
        // atomically first, making state=1 attachment mutually exclusive.
        $claim = $db->prepare('UPDATE lh_koshop_media_uploads SET state = 2, updated_at = ? WHERE upload_id = ? AND state = 0');
        if ($claim === false || $claim->execute(array(time(), (string)$uploadId)) !== true) return false;
        if ($claim->rowCount() !== 1 || $db->inTransaction()) return false;
        $result = koshopRemoveGuardedMediaFiles($directory, $row);
        if (!$result['safe']) return false;
        return koshopDeleteMediaUploadManifest($db, $uploadId, $directory) === 1;
    } catch (Throwable $cleanupError) {
        // Never replace the original send error or destroy ambiguous media.
        error_log('[koshopchat] Failed to verify/recover media upload manifest: ' . $cleanupError->getMessage());
        return false;
    } finally {
        if ($locked) {
            try {
                $release = $db->prepare('SELECT RELEASE_LOCK(?)');
                $release->execute(array($lockName));
            } catch (Throwable $ignored) {}
        }
    }
}

/**
 * Reclaim only manifest-owned pending files. Attached uploads are never touched.
 * A 24-hour grace period is used by the cron entry point; state=2 rows are
 * retried after interrupted cleanup.
 */
function koshopCleanupStaleMediaUploads(PDO $db, $uploadDir, $now = null, $graceSeconds = 86400, $limit = 100)
{
    if ($db->inTransaction()) throw new RuntimeException('Media cleanup cannot run inside another transaction');
    $now = $now === null ? time() : (int)$now;
    $graceSeconds = max(3600, (int)$graceSeconds);
    $limit = min(500, max(1, (int)$limit));
    $cutoff = $now - $graceSeconds;
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $lockName = 'koshop_media_upload_cleanup';
    $locked = false;
    $result = array('claimed' => 0, 'removed_files' => 0, 'removed_rows' => 0, 'failed' => 0);

    try {
        if ($driver === 'mysql') {
            $lock = $db->prepare('SELECT GET_LOCK(?, 0)');
            if ($lock === false || $lock->execute(array($lockName)) !== true)
                throw new RuntimeException('Media cleanup advisory lock query failed');
            $lockValue = $lock->fetchColumn();
            if ($lockValue === 0 || $lockValue === '0') return $result;
            if ($lockValue !== 1 && $lockValue !== '1')
                throw new RuntimeException('Media cleanup advisory lock result unavailable');
            $locked = true;
        }

        if ($db->beginTransaction() !== true || !$db->inTransaction())
            throw new RuntimeException('Media cleanup claim transaction did not start');
        // Put recently attempted failures behind older, unprocessed manifests.
        $sql = 'SELECT upload_id, file_name, thumbnail_name FROM lh_koshop_media_uploads ' .
            'WHERE state IN (0, 2) AND created_at <= ? ORDER BY updated_at ASC, id ASC LIMIT ' . $limit;
        if ($driver === 'mysql') $sql .= ' FOR UPDATE';
        $stmt = $db->prepare($sql);
        if ($stmt === false || $stmt->execute(array($cutoff)) !== true)
            throw new RuntimeException('Media cleanup pending selection failed');
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        if (!is_array($rows) || ($stmt->errorCode() !== null && $stmt->errorCode() !== '00000'))
            throw new RuntimeException('Media cleanup pending fetch failed');

        $claim = $db->prepare(
            'UPDATE lh_koshop_media_uploads SET state = 2, updated_at = ? ' .
            'WHERE upload_id = ? AND state IN (0, 2)'
        );
        if ($claim === false) throw new RuntimeException('Media cleanup claim preparation failed');
        $claimedRows = array();
        foreach ($rows as $row) {
            if ($claim->execute(array($now, $row['upload_id'])) !== true)
                throw new RuntimeException('Media cleanup claim update failed');
            // Selection is not deletion authority. Only a row that actually
            // transitioned under the conditional update may reach the disk.
            if ($claim->rowCount() === 1) {
                $result['claimed']++;
                $claimedRows[] = $row;
            } else {
                $result['failed']++;
            }
        }
        if ($db->commit() !== true || $db->inTransaction())
            throw new RuntimeException('Media cleanup claim commit could not be confirmed');

        $directory = is_dir($uploadDir) ? realpath($uploadDir) : false;
        if ($directory === false) {
            $result['failed'] += count($claimedRows);
            return $result;
        }
        $delete = $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id = ? AND state = 2');
        if ($delete === false) throw new RuntimeException('Media cleanup row delete preparation failed');
        foreach ($claimedRows as $row) {
            $cleanup = koshopRemoveGuardedMediaFiles($directory, $row);
            $result['removed_files'] += $cleanup['removed_files'];
            if (!$cleanup['safe']) {
                $result['failed']++;
                continue;
            }
            if ($delete->execute(array($row['upload_id'])) !== true) {
                $result['failed']++;
                continue;
            }
            $deleted = $delete->rowCount();
            if ($deleted !== 1) $result['failed']++;
            $result['removed_rows'] += $deleted;
            if ($deleted === 1 && !koshopRemoveMediaUploadGuard($directory,$row['upload_id'])) $result['failed']++;
        }
        return $result;
    } catch (Throwable $e) {
        try {
            if ($db->inTransaction() && $db->rollBack() !== true)
                error_log('[koshopchat] Media cleanup rollback could not be confirmed');
        } catch (Throwable $rollbackError) {
            error_log('[koshopchat] Media cleanup rollback failed; original error retained');
        }
        throw $e;
    } finally {
        if ($locked) {
            try {
                $release = $db->prepare('SELECT RELEASE_LOCK(?)');
                $release->execute(array($lockName));
            } catch (Throwable $ignored) {
            }
        }
    }
}


function koshopRemoveAttachedMediaUploadGuard($uploadDir, $uploadId)
{
    if (!is_string($uploadDir) || !is_dir($uploadDir)
        || preg_match('/\\A[a-f0-9]{32}\\z/D', (string)$uploadId) !== 1) return false;
    $directory = realpath($uploadDir);
    if ($directory === false) return false;
    $guardPath = $directory . DIRECTORY_SEPARATOR . koshopMediaUploadGuardName($uploadId);
    clearstatcache(true, $guardPath);
    // file_exists() returns false for a dangling symlink. Reject it before
    // treating a genuinely absent guard as a completed cleanup.
    if (is_link($guardPath)) return false;
    if (file_exists($guardPath)) {
        if (!koshopMediaUploadGuardMatches($guardPath,$uploadId) || !@unlink($guardPath)) return false;
    }
    // Absence can be the result of a previous unlink whose directory sync
    // failed. Only report a confirmed guard cleanup after a verified sync.
    try {
        koshopSyncMediaDirectory($directory, 'Unable to persist media guard cleanup directory');
        return true;
    } catch (Throwable $e) {
        error_log('[koshopchat] Media guard cleanup directory sync unavailable');
        return false;
    }
}

// The cron's keyset checkpoint is a hidden internal record in the existing
// LHC configuration table. Only a timestamp and manifest ID are stored.
// Do not modify attachment updated_at: it is the retention authority.
const KOSHOP_ATTACHED_PURGE_CURSOR_KEY = 'koshop_media_attached_purge_cursor_v1';
const KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN = 'KoShop internal attached media purge cursor v1';

function koshopReadAttachedPurgeCursor(PDO $db, $driver)
{
    $sql = 'SELECT `value`, `type`, `hidden`, `explain` FROM lh_chat_config WHERE `identifier` = ?';
    if ($driver === 'mysql') $sql .= ' FOR UPDATE';
    $stmt = $db->prepare($sql);
    if ($stmt === false || $stmt->execute(array(KOSHOP_ATTACHED_PURGE_CURSOR_KEY)) !== true)
        throw new RuntimeException('Attached media purge cursor read failed');
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if ($row === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
        throw new RuntimeException('Attached media purge cursor fetch failed');
    if ($row === false) return array('exists' => false, 'cursor' => null);
    if ((int)$row['type'] !== 0 || (int)$row['hidden'] !== 1 || $row['explain'] !== KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN) {
        throw new RuntimeException('KoShop attached purge cursor key is not owned by the reconciliation task');
    }
    $raw = $row['value'];
    $cursor = is_string($raw) && strlen($raw) <= 128 ? json_decode($raw, true) : false;
    if ($raw === 'null') return array('exists' => true, 'cursor' => null);
    if (!is_array($cursor) || count($cursor) !== 2 || !isset($cursor['updated_at'], $cursor['id'])
        || !is_int($cursor['updated_at']) || $cursor['updated_at'] < 0 || !is_int($cursor['id']) || $cursor['id'] <= 0) {
        // A corrupted owned checkpoint is not deletion authority. Restart the
        // bounded scan from the beginning under the same database lock.
        error_log('[koshopchat] Invalid attached media purge cursor; restarting scan');
        $cursor = null;
    }
    return array('exists' => true, 'cursor' => $cursor);
}

function koshopWriteAttachedPurgeCursor(PDO $db, $exists, $cursor)
{
    $value = json_encode($cursor, JSON_THROW_ON_ERROR);
    if ($exists) {
        $stmt = $db->prepare('UPDATE lh_chat_config SET `value` = ? WHERE `identifier` = ? AND `type` = 0 AND `hidden` = 1 AND `explain` = ?');
        if ($stmt === false || $stmt->execute(array($value, KOSHOP_ATTACHED_PURGE_CURSOR_KEY, KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN)) !== true)
            throw new RuntimeException('Attached media purge cursor update failed');
        if ($stmt->rowCount() === 0) {
            // An unchanged checkpoint is legitimate, but an absent or
            // replaced ownership record is not a successful save.
            $check = $db->prepare('SELECT `value` FROM lh_chat_config WHERE `identifier` = ? AND `type` = 0 AND `hidden` = 1 AND `explain` = ?');
            if ($check === false || $check->execute(array(KOSHOP_ATTACHED_PURGE_CURSOR_KEY, KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN)) !== true
                || $check->fetchColumn() !== $value)
                throw new RuntimeException('Attached media purge cursor update was not confirmed');
        } elseif ($stmt->rowCount() !== 1) {
            throw new RuntimeException('Unexpected attached media purge cursor row count');
        }
    } else {
        $stmt = $db->prepare('INSERT INTO lh_chat_config (`identifier`, `value`, `type`, `hidden`, `explain`) VALUES (?, ?, 0, 1, ?)');
        if ($stmt === false || $stmt->execute(array(KOSHOP_ATTACHED_PURGE_CURSOR_KEY, $value, KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN)) !== true || $stmt->rowCount() !== 1)
            throw new RuntimeException('Attached media purge cursor insert failed');
    }
}

function koshopSelectAttachedPurgeBatch(PDO $db, $driver, $cutoff, $limit, $cursor)
{
    $sql = 'SELECT id, upload_id, updated_at FROM lh_koshop_media_uploads WHERE state = 1 AND updated_at <= ?';
    $args = array($cutoff);
    if ($cursor !== null) {
        $sql .= ' AND (updated_at > ? OR (updated_at = ? AND id > ?))';
        $args = array_merge($args, array($cursor['updated_at'], $cursor['updated_at'], $cursor['id']));
    }
    $sql .= ' ORDER BY updated_at ASC, id ASC LIMIT ' . (int)$limit;
    if ($driver === 'mysql') $sql .= ' FOR UPDATE';
    $stmt = $db->prepare($sql);
    if ($stmt === false || $stmt->execute($args) !== true)
        throw new RuntimeException('Attached media purge selection failed');
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    if (!is_array($rows) || ($stmt->errorCode() !== null && $stmt->errorCode() !== '00000'))
        throw new RuntimeException('Attached media purge fetch failed');
    return $rows;
}

/**
 * Purge only attached manifest metadata after the audit retention period.
 * Message rows and media files are never modified by this operation.
 */
function koshopPurgeAttachedMediaUploadMetadata(PDO $db, $uploadDir, $now = null, $retentionSeconds = 2592000, $limit = 500, $persistentCursor = false)
{
    if ($db->inTransaction()) throw new RuntimeException('Attached media purge cannot run inside another transaction');
    $now = $now === null ? time() : (int)$now;
    $retentionSeconds = max(86400, (int)$retentionSeconds);
    $limit = min(500, max(1, (int)$limit));
    $cutoff = $now - $retentionSeconds;
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $lockName = 'koshop_media_upload_attached_purge';
    $locked = false;
    $result = array('deleted_rows' => 0, 'failed' => 0, 'cutoff' => $cutoff);

    try {
        if ($driver === 'mysql') {
            $lock = $db->prepare('SELECT GET_LOCK(?, 0)');
            if ($lock === false || $lock->execute(array($lockName)) !== true)
                throw new RuntimeException('Attached media purge advisory lock query failed');
            $lockValue=$lock->fetchColumn();
            if ($lockValue===0 || $lockValue==='0') return $result;
            if ($lockValue!==1 && $lockValue!=='1')
                throw new RuntimeException('Attached media purge advisory lock result unavailable');
            $locked = true;
        }

        if ($db->beginTransaction() !== true || !$db->inTransaction())
            throw new RuntimeException('Attached media purge transaction did not start');
        $checkpoint = $persistentCursor ? koshopReadAttachedPurgeCursor($db, $driver) : array('exists' => false, 'cursor' => null);
        $rows = koshopSelectAttachedPurgeBatch($db, $driver, $cutoff, $limit, $checkpoint['cursor']);
        // Wrap once when the checkpoint reaches the end. Every pass stays
        // bounded, even when all guards at the start are permanently invalid.
        if (!$rows && $checkpoint['cursor'] !== null) {
            $rows = koshopSelectAttachedPurgeBatch($db, $driver, $cutoff, $limit, null);
        }
        $eligibleIDs = array();
        foreach ($rows as $row) {
            if (!koshopRemoveAttachedMediaUploadGuard($uploadDir, $row['upload_id'])) {
                $result['failed']++;
                continue;
            }
            $eligibleIDs[] = (int)$row['id'];
        }

        if (count($eligibleIDs) > 0) {
            $placeholders = implode(',', array_fill(0, count($eligibleIDs), '?'));
            $delete = $db->prepare(
                'DELETE FROM lh_koshop_media_uploads WHERE state = 1 AND updated_at <= ? AND id IN (' . $placeholders . ')'
            );
            if ($delete === false || $delete->execute(array_merge(array($cutoff), $eligibleIDs)) !== true)
                throw new RuntimeException('Attached media purge metadata delete failed');
            $result['deleted_rows'] = $delete->rowCount();
            if ($result['deleted_rows'] !== count($eligibleIDs))
                throw new RuntimeException('Attached media purge metadata delete was not confirmed');
        }
        if ($persistentCursor) {
            $cursor = null;
            if (count($rows) === $limit) {
                $last = $rows[count($rows) - 1];
                $cursor = array('updated_at' => (int)$last['updated_at'], 'id' => (int)$last['id']);
            }
            koshopWriteAttachedPurgeCursor($db, $checkpoint['exists'], $cursor);
        }
        if ($db->commit() !== true || $db->inTransaction())
            throw new RuntimeException('Attached media purge commit could not be confirmed');
        return $result;
    } catch (Throwable $e) {
        try {
            if ($db->inTransaction() && $db->rollBack() !== true)
                error_log('[koshopchat] Attached media purge rollback could not be confirmed');
        } catch (Throwable $rollbackError) {
            error_log('[koshopchat] Attached media purge rollback failed; original error retained');
        }
        throw $e;
    } finally {
        if ($locked) {
            try {
                $release = $db->prepare('SELECT RELEASE_LOCK(?)');
                $release->execute(array($lockName));
            } catch (Throwable $ignored) {
            }
        }
    }
}


/** Return true when either cron phase encountered a blocked or failed item. */
function koshopMediaReconciliationHasFailures($cleanupResult, $purgeResult)
{
    return (int)($cleanupResult['failed'] ?? 0) > 0 || (int)($purgeResult['failed'] ?? 0) > 0;
}
