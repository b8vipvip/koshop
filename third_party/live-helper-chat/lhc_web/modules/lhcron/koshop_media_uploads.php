<?php
/**
 * Reconcile interrupted seller media uploads.
 * Run: php cron.php -s site_admin -c cron/koshop_media_uploads
 */
require_once dirname(__DIR__) . '/lhkoshopchat/media-upload-reconciliation.php';
$db = ezcDbInstance::get();
$uploadDir = getenv('KOSHOP_UPLOAD_DIR') ?: dirname(__DIR__, 3) . '/var/koshop_uploads';
$result = koshopCleanupStaleMediaUploads($db, $uploadDir, time(), 86400, 100);
echo 'Seller media reconciliation: ' . json_encode($result, JSON_UNESCAPED_SLASHES) . PHP_EOL;
