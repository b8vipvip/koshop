<?php
/**
 * Reconcile interrupted buyer/seller media uploads and purge old attached manifest metadata.
 * Run: php cron.php -s site_admin -c cron/koshop_media_uploads
 */
require_once dirname(__DIR__) . '/lhkoshopchat/media-upload-reconciliation.php';
$db = ezcDbInstance::get();
$uploadDir = getenv('KOSHOP_UPLOAD_DIR') ?: dirname(__DIR__, 3) . '/var/koshop_uploads';
$result = koshopCleanupStaleMediaUploads($db, $uploadDir, time(), 86400, 100);
$retentionSeconds = max(86400, (int)(getenv('KOSHOP_MEDIA_ATTACHED_RETENTION_SECONDS') ?: 2592000));
$purged = koshopPurgeAttachedMediaUploadMetadata($db, $uploadDir, time(), $retentionSeconds, 500);
echo 'Seller media reconciliation: ' . json_encode($result, JSON_UNESCAPED_SLASHES) . PHP_EOL;
echo 'Attached media manifest metadata purge: ' . json_encode($purged, JSON_UNESCAPED_SLASHES) . PHP_EOL;

if (koshopMediaReconciliationHasFailures($result, $purged)) {
    fwrite(STDERR, "Media reconciliation blocked or incomplete; inspect the summaries above and retain unresolved manifests for manual review.\n");
    exit(1);
}
