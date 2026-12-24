<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/rate-limit.php';

function rateCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$directory = sys_get_temp_dir() . '/koshop-rate-limit-' . bin2hex(random_bytes(8));
$first = koshopRateLimitCheck($directory, 'send|ip|198.51.100.10', 2, 60, 100);
$second = koshopRateLimitCheck($directory, 'send|ip|198.51.100.10', 2, 60, 101);
$third = koshopRateLimitCheck($directory, 'send|ip|198.51.100.10', 2, 60, 102);
rateCheck($first['allowed'] && $second['allowed'], 'Requests within the fixed-window limit must pass.');
rateCheck(!$third['allowed'] && $third['retry_after'] === 18, 'The request over the limit must be rejected with the exact retry window.');
$reset = koshopRateLimitCheck($directory, 'send|ip|198.51.100.10', 2, 60, 160);
rateCheck($reset['allowed'] && $reset['count'] === 1, 'A new window must reset the counter.');
$separate = koshopRateLimitCheck($directory, 'send|session|198.51.100.10|session-b', 1, 60, 102);
rateCheck($separate['allowed'], 'A different session bucket must not inherit another session count.');

$blocked = koshopPublicRateLimit($directory, 'upload', '198.51.100.11', 10, 60, 'session-a', 1, 60, 100);
$blocked = koshopPublicRateLimit($directory, 'upload', '198.51.100.11', 10, 60, 'session-a', 1, 60, 101);
rateCheck(!$blocked['allowed'] && $blocked['status'] === 429 && $blocked['retry_after'] === 19, 'The combined IP/session limiter must return 429 with a retry delay.');

$notDirectory = $directory . '/not-a-directory';
file_put_contents($notDirectory, 'x');
$storageFailure = koshopRateLimitCheck($notDirectory . '/child', 'key', 1, 60, 100);
rateCheck(!empty($storageFailure['storage_error']), 'Limiter storage errors must fail closed.');

$cut = koshopSafeUtf8Cut(str_repeat('买家', 100), 101);
rateCheck(strlen($cut) <= 101 && preg_match('//u', $cut) === 1, 'UTF-8 truncation must not split a multi-byte character.');

$untrusted = koshopPublicClientIp(array(
    'REMOTE_ADDR' => '203.0.113.10',
    'HTTP_CF_CONNECTING_IP' => '198.51.100.20',
    'HTTP_X_FORWARDED_FOR' => '198.51.100.21',
), array('127.0.0.1'));
rateCheck($untrusted === '203.0.113.10', 'Forwarded headers from an untrusted peer must be ignored.');

$cloudflare = koshopPublicClientIp(array(
    'REMOTE_ADDR' => '127.0.0.1',
    'HTTP_CF_CONNECTING_IP' => '198.51.100.22',
), array('127.0.0.1'));
rateCheck($cloudflare === '198.51.100.22', 'Cloudflare client IP is accepted only behind a trusted proxy.');

$forwarded = koshopPublicClientIp(array(
    'REMOTE_ADDR' => '10.0.0.2',
    'HTTP_X_FORWARDED_FOR' => '192.0.2.30, 10.0.0.3',
), array('10.0.0.0/8'));
rateCheck($forwarded === '192.0.2.30', 'The rightmost untrusted X-Forwarded-For hop must be selected.');


$cleanupKey = 'expiry-lock-fixture';
$cleanupPath = $directory . '/' . hash('sha256', $cleanupKey) . '.json';
file_put_contents($cleanupPath, '{"window_start":100,"count":1}');
touch($cleanupPath, 100);
$inFlight = fopen($cleanupPath, 'r+');
rateCheck(is_resource($inFlight) && flock($inFlight, LOCK_EX), 'Fixture must acquire active bucket lock.');
koshopRateLimitCleanup($directory, 100000);
clearstatcache(true, $cleanupPath);
rateCheck(is_file($cleanupPath), 'Cleanup must not unlink an expired bucket while a request holds its lock.');
flock($inFlight, LOCK_UN);
koshopRateLimitCleanup($directory, 100000);
clearstatcache(true, $cleanupPath);
rateCheck(!file_exists($cleanupPath), 'Expired bucket must be removable after the active lock is released.');

file_put_contents($cleanupPath, '{"window_start":99960,"count":1}');
rateCheck(!koshopRateLimitBucketMatchesPath($inFlight, $cleanupPath),
    'A handle opened before cleanup must not count against the recreated directory entry.');
fclose($inFlight);
$replacement = koshopRateLimitCheck($directory, $cleanupKey, 1, 60, 100000);
rateCheck(!$replacement['allowed'] && $replacement['count'] === 2,
    'The new path must retain its own counter rather than the unlinked inode.');


$firstNetwork = koshopPublicRateLimit($directory, 'send-network-fixture', '198.51.100.10', 10, 60, 'fixture-session', 1, 60, 100);
$secondNetwork = koshopPublicRateLimit($directory, 'send-network-fixture', '198.51.100.11', 10, 60, 'fixture-session', 1, 60, 101);
$independentSession = koshopPublicRateLimit($directory, 'send-network-fixture', '198.51.100.11', 10, 60, 'another-session', 1, 60, 101);
rateCheck($firstNetwork['allowed'] && !$secondNetwork['allowed'] && $secondNetwork['status'] === 429 && $independentSession['allowed'],
    'A verified session must retain its budget across networks; unrelated sessions remain separate.');
$nextWindow = koshopPublicRateLimit($directory, 'send-network-fixture', '198.51.100.12', 10, 60, 'fixture-session', 1, 60, 160);
rateCheck($nextWindow['allowed'], 'The session budget must reset in the next normal window.');

$v6a = koshopPublicClientIp(['REMOTE_ADDR'=>'2001:0DB8:0:0:0:0:0:1'], []);
$v6b = koshopPublicClientIp(['REMOTE_ADDR'=>'2001:db8::1'], []);
rateCheck($v6a === $v6b && $v6a === '2001:db8::1', 'Equivalent IPv6 address spellings must resolve identically.');
$firstV6 = koshopPublicRateLimit($directory, 'ip-normalization-fixture', '2001:0DB8:0:0:0:0:0:1', 1, 60, '', null, null, 100);
$secondV6 = koshopPublicRateLimit($directory, 'ip-normalization-fixture', '2001:db8::1', 1, 60, '', null, null, 101);
rateCheck($firstV6['allowed'] && !$secondV6['allowed'] && $secondV6['status'] === 429,
    'Equivalent IPv6 addresses must retain the same IP-wide budget.');

foreach (glob($directory . '/*') ?: array() as $file) @unlink($file);
@rmdir($directory);

echo "PASS public chat rate limits: atomic fixed windows, per-session isolation, and trusted proxy IP resolution.\n";
