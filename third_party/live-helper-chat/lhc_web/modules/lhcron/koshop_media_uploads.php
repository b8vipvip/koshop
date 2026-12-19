<?php
/**
 * Reconcile interrupted buyer/seller media uploads and purge old attached manifest metadata.
 * Run: php cron.php -s site_admin -c cron/koshop_media_uploads
 */
require_once dirname(__DIR__) . '/lhkoshopchat/media-upload-reconciliation.php';
$uploadDirSetting = getenv('KOSHOP_UPLOAD_DIR');
if (!is_string($uploadDirSetting) || trim($uploadDirSetting) === ''
    || $uploadDirSetting[0] !== DIRECTORY_SEPARATOR) {
    fwrite(STDERR, "ERROR: KOSHOP_UPLOAD_DIR must be set to the same absolute upload directory used by PHP-FPM; no cleanup was attempted.\\n");
    exit(2);
}
$uploadDir = realpath($uploadDirSetting);
if ($uploadDir === false || !is_dir($uploadDir) || !is_writable($uploadDir)) {
    fwrite(STDERR, "ERROR: KOSHOP_UPLOAD_DIR does not resolve to a writable directory; no cleanup was attempted.\\n");
    exit(2);
}

$db = ezcDbInstance::get();
$result = koshopCleanupStaleMediaUploads($db, $uploadDir, time(), 86400, 100);
$retentionSeconds = max(86400, (int)(getenv('KOSHOP_MEDIA_ATTACHED_RETENTION_SECONDS') ?: 2592000));
$purged = koshopPurgeAttachedMediaUploadMetadata($db, $uploadDir, time(), $retentionSeconds, 500);
echo 'Koshop media upload directory: ' . $uploadDir . PHP_EOL;
echo 'Seller media reconciliation: ' . json_encode($result, JSON_UNESCAPED_SLASHES) . PHP_EOL;
echo 'Attached media manifest metadata purge: ' . json_encode($purged, JSON_UNESCAPED_SLASHES) . PHP_EOL;

$failed = (int)($result['failed'] ?? 0) + (int)($purged['failed'] ?? 0);
if ($failed > 0) {
    fwrite(STDERR, 'ERROR: ' . $failed . ' media cleanup item(s) failed; manifests and files were preserved for retry. Verify that PHP-FPM and this CLI service use the same real upload directory and mount.' . PHP_EOL);
    exit(1);
}
