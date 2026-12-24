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

function koshopRegisterMediaUpload(PDO $db, $chatId, $requestId, $fileName, $thumbnailName = null, $now = null, $uploadDir = null)
{
    // A manifest must be durable before caller moves any uploaded files.
    // Never create a guard or insert into a caller-owned transaction.
    if ($db->inTransaction()) throw new RuntimeException('Media manifest requires an independent committed insert');
    $now = $now === null ? time() : (int)$now;
    $uploadId = bin2hex(random_bytes(16));
    $directory = is_string($uploadDir) && is_dir($uploadDir) ? realpath($uploadDir) : false;
    if ($directory === false) throw new RuntimeException('Media upload storage directory is unavailable');
    $guardPath = $directory . DIRECTORY_SEPARATOR . koshopMediaUploadGuardName($uploadId);
    $guardHandle = @fopen($guardPath, 'x');
    if ($guardHandle === false) throw new RuntimeException('Unable to create media upload storage guard');
    try {
        $guardContents = 'koshop-media-upload:' . $uploadId . "\\n";
        // A short write is also a failure: reconciliation requires the exact guard.
        if (fwrite($guardHandle, $guardContents) !== strlen($guardContents) || !fflush($guardHandle)) {
            throw new RuntimeException('Unable to persist media upload storage guard');
        }
    } catch (Throwable $e) {
        fclose($guardHandle);
        @unlink($guardPath);
        throw $e;
    }
    fclose($guardHandle);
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
    $stmt->execute(array((string)$uploadId));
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
            $lock->execute(array($lockName));
            $locked = (int)$lock->fetchColumn() === 1;
            if (!$locked) return false;
        }
        $stmt = $db->prepare('SELECT upload_id, file_name, thumbnail_name, state FROM lh_koshop_media_uploads WHERE upload_id = ? LIMIT 1');
        $stmt->execute(array((string)$uploadId));
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) return false;

        if ((int)$row['state'] === 1) {
            return koshopRemoveMediaUploadGuard($uploadDir, $uploadId);
        }
        // A cleanup claim belongs to the sweeper, not the failed request.
        if ((int)$row['state'] !== 0) return false;
        $directory = is_string($uploadDir) && is_dir($uploadDir) ? realpath($uploadDir) : false;
        if ($directory === false) return false;

        // A pending SELECT is not authority to delete files: attachment
        // might commit between the read and cleanup. Claim pending state
        // atomically first, making state=1 attachment mutually exclusive.
        $claim = $db->prepare('UPDATE lh_koshop_media_uploads SET state = 2, updated_at = ? WHERE upload_id = ? AND state = 0');
        $claim->execute(array(time(), (string)$uploadId));
        if ($claim->rowCount() !== 1) return false;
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
            $lock->execute(array($lockName));
            $locked = (int)$lock->fetchColumn() === 1;
            if (!$locked) return $result;
        }

        $db->beginTransaction();
        // Put recently attempted failures behind older, unprocessed manifests.
        $sql = 'SELECT upload_id, file_name, thumbnail_name FROM lh_koshop_media_uploads ' .
            'WHERE state IN (0, 2) AND created_at <= ? ORDER BY updated_at ASC, id ASC LIMIT ' . $limit;
        if ($driver === 'mysql') $sql .= ' FOR UPDATE';
        $stmt = $db->prepare($sql);
        $stmt->execute(array($cutoff));
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $claim = $db->prepare(
            'UPDATE lh_koshop_media_uploads SET state = 2, updated_at = ? ' .
            'WHERE upload_id = ? AND state IN (0, 2)'
        );
        foreach ($rows as $row) {
            $claim->execute(array($now, $row['upload_id']));
            if ($claim->rowCount() === 1) $result['claimed']++;
        }
        $db->commit();

        $directory = is_dir($uploadDir) ? realpath($uploadDir) : false;
        if ($directory === false) {
            $result['failed'] = count($rows);
            return $result;
        }
        $delete = $db->prepare('DELETE FROM lh_koshop_media_uploads WHERE upload_id = ? AND state = 2');
        foreach ($rows as $row) {
            $cleanup = koshopRemoveGuardedMediaFiles($directory, $row);
            $result['removed_files'] += $cleanup['removed_files'];
            if (!$cleanup['safe']) {
                $result['failed']++;
                continue;
            }
            $delete->execute(array($row['upload_id']));
            $deleted = $delete->rowCount();
            $result['removed_rows'] += $deleted;
            if ($deleted === 1 && !koshopRemoveMediaUploadGuard($directory,$row['upload_id'])) $result['failed']++;
        }
        return $result;
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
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
    if (!file_exists($guardPath)) return true;
    if (!koshopMediaUploadGuardMatches($guardPath,$uploadId)) return false;
    return @unlink($guardPath);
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
    $stmt->execute(array(KOSHOP_ATTACHED_PURGE_CURSOR_KEY));
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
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
        $stmt->execute(array($value, KOSHOP_ATTACHED_PURGE_CURSOR_KEY, KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN));
    } else {
        $stmt = $db->prepare('INSERT INTO lh_chat_config (`identifier`, `value`, `type`, `hidden`, `explain`) VALUES (?, ?, 0, 1, ?)');
        $stmt->execute(array(KOSHOP_ATTACHED_PURGE_CURSOR_KEY, $value, KOSHOP_ATTACHED_PURGE_CURSOR_EXPLAIN));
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
    $stmt->execute($args);
    return $stmt->fetchAll(PDO::FETCH_ASSOC);
}

/**
 * Purge only attached manifest metadata after the audit retention period.
 * Message rows and media files are never modified by this operation.
 */
function koshopPurgeAttachedMediaUploadMetadata(PDO $db, $uploadDir, $now = null, $retentionSeconds = 2592000, $limit = 500, $persistentCursor = false)
{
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
            $lock->execute(array($lockName));
            $locked = (int)$lock->fetchColumn() === 1;
            if (!$locked) return $result;
        }

        $db->beginTransaction();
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
            $delete->execute(array_merge(array($cutoff), $eligibleIDs));
            $result['deleted_rows'] = $delete->rowCount();
        }
        if ($persistentCursor) {
            $cursor = null;
            if (count($rows) === $limit) {
                $last = $rows[count($rows) - 1];
                $cursor = array('updated_at' => (int)$last['updated_at'], 'id' => (int)$last['id']);
            }
            koshopWriteAttachedPurgeCursor($db, $checkpoint['exists'], $cursor);
        }
        $db->commit();
        return $result;
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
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
