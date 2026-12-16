<?php
function sellerReadLogCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$autoStart = strpos($source, 'function koshopAutoAcceptChat(');
$autoEnd = strpos($source, "\nfunction ", $autoStart + 1);
sellerReadLogCheck($autoStart !== false && $autoEnd !== false, 'Auto-accept helper must exist.');
$auto = substr($source, $autoStart, $autoEnd - $autoStart);
sellerReadLogCheck(strpos($auto, 'Failed to persist auto-accepted chat state') !== false,
    'Both failed auto-accept persistence attempts must be logged.');
sellerReadLogCheck(strpos($auto, 'Failed to auto-accept queued chat') !== false,
    'Unexpected auto-accept failures must be logged.');

$readStart = strpos($source, "if (\$action === 'read')");
$readEnd = strpos($source, "if (\$action === 'star'", $readStart + 1);
sellerReadLogCheck($readStart !== false && $readEnd !== false, 'Explicit read action must exist.');
$read = substr($source, $readStart, $readEnd - $readStart);
foreach (array(
    'LHC markAsRead failed; applying user_status fallback',
    'Failed to persist user_status fallback after read',
    'Failed to advance seller read cursor on explicit read',
    'Failed to persist legacy unread flags after explicit read'
) as $message) {
    sellerReadLogCheck(strpos($read, $message) !== false, 'Missing explicit-read diagnostic: ' . $message);
}
sellerReadLogCheck(strpos($read, 'throw $e;') !== false,
    'A failed stable read cursor must remain a failed request, not return false success.');

echo "PASS seller auto-accept and explicit-read persistence failures are observable.\n";
