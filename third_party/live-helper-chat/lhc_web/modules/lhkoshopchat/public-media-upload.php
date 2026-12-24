<?php

/**
 * Persist a buyer upload's message and manifest attachment state atomically.
 * The manifest and guard must already exist, and the uploaded file must have
 * been moved into the guarded directory before this function is called.
 */
function koshopPersistPublicMediaUpload(PDO $db, $uploadDir, $uploadId, callable $persistMessage) {
    if ($db->inTransaction()) {
        throw new RuntimeException('Public media upload cannot start inside another transaction');
    }

    try {
        if ($db->beginTransaction() !== true || !$db->inTransaction()) {
            throw new RuntimeException('Buyer media transaction did not start');
        }
        $result = $persistMessage();
        koshopMarkMediaUploadAttached($db, $uploadId);
        if ($db->commit() !== true) {
            throw new RuntimeException('Buyer media commit could not be confirmed');
        }
        // State=1 means the message and media reference are committed. The
        // guard is no longer needed; the scheduled reconciler never deletes
        // attached media.
        if (!koshopRemoveMediaUploadGuard($uploadDir, $uploadId))
            error_log('[koshopchat] Buyer media post-commit guard cleanup deferred');
        return $result;
    } catch (Throwable $e) {
        $recoverySafe = true;
        try {
            if ($db->inTransaction() && $db->rollBack() !== true) $recoverySafe = false;
        } catch (Throwable $rollbackError) {
            $recoverySafe = false;
        }
        // When rollback cannot be verified, leave the guarded manifest and
        // files for the existing reconciler; never delete on an unknown state.
        if (!$recoverySafe || !koshopRecoverFailedMediaUpload($db, $uploadDir, $uploadId)) {
            error_log('[koshopchat] Buyer media upload recovery deferred for manifest ' . $uploadId);
        }
        throw $e;
    }
}
