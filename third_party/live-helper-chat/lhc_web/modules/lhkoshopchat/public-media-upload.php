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

    $db->beginTransaction();
    try {
        $result = $persistMessage();
        koshopMarkMediaUploadAttached($db, $uploadId);
        $db->commit();
        // State=1 means the message and media reference are committed. The
        // guard is no longer needed; the scheduled reconciler never deletes
        // attached media.
        koshopRemoveMediaUploadGuard($uploadDir, $uploadId);
        return $result;
    } catch (Throwable $e) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        if (!koshopRecoverFailedMediaUpload($db, $uploadDir, $uploadId)) {
            error_log('[koshopchat] Buyer media upload recovery deferred for manifest ' . $uploadId);
        }
        throw $e;
    }
}
