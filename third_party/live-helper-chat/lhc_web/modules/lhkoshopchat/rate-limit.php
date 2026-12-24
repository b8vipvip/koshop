<?php

/**
 * Truncate a UTF-8 value without cutting a multi-byte character.
 */
function koshopSafeUtf8Cut($value, $maximumBytes) {
    $value = (string)$value;
    $maximumBytes = max(0, (int)$maximumBytes);
    if (strlen($value) <= $maximumBytes) return $value;
    if (function_exists('mb_strcut')) return mb_strcut($value, 0, $maximumBytes, 'UTF-8');

    $value = substr($value, 0, $maximumBytes);
    while ($value !== '' && preg_match('//u', $value) !== 1) {
        $value = substr($value, 0, -1);
    }
    return $value;
}

/**
 * Match a client address against an exact trusted proxy IP or CIDR.
 */
function koshopIpMatchesCidr($ip, $cidr) {
    $parts = explode('/', trim((string)$cidr), 2);
    $network = trim($parts[0]);
    $ipBytes = @inet_pton((string)$ip);
    $networkBytes = @inet_pton($network);
    if ($ipBytes === false || $networkBytes === false || strlen($ipBytes) !== strlen($networkBytes)) {
        return false;
    }

    $bits = strlen($ipBytes) * 8;
    $prefix = isset($parts[1]) ? filter_var($parts[1], FILTER_VALIDATE_INT) : $bits;
    if ($prefix === false || $prefix < 0 || $prefix > $bits) {
        return false;
    }

    $wholeBytes = intdiv($prefix, 8);
    $remainingBits = $prefix % 8;
    if ($wholeBytes > 0 && substr($ipBytes, 0, $wholeBytes) !== substr($networkBytes, 0, $wholeBytes)) {
        return false;
    }
    if ($remainingBits === 0) {
        return true;
    }

    $mask = (0xff << (8 - $remainingBits)) & 0xff;
    return (ord($ipBytes[$wholeBytes]) & $mask) === (ord($networkBytes[$wholeBytes]) & $mask);
}

function koshopIsTrustedProxy($ip, $trustedProxyIps) {
    foreach ((array)$trustedProxyIps as $trusted) {
        if (koshopIpMatchesCidr($ip, $trusted)) {
            return true;
        }
    }
    return false;
}

/**
 * Forwarded client headers are honored only when REMOTE_ADDR is explicitly trusted.
 * For X-Forwarded-For, walk right-to-left and skip trusted proxy hops.
 */
function koshopCanonicalClientIp($ip) {
    $bytes = @inet_pton((string)$ip);
    return $bytes === false ? 'unknown' : inet_ntop($bytes);
}

function koshopPublicClientIp($server = null, $trustedProxyIps = null) {
    $server = is_array($server) ? $server : $_SERVER;
    if ($trustedProxyIps === null) {
        $trustedProxyIps = array_filter(array_map('trim', explode(',', (string)getenv('KOSHOP_TRUSTED_PROXY_IPS'))));
    }

    $remote = trim((string)($server['REMOTE_ADDR'] ?? ''));
    if (filter_var($remote, FILTER_VALIDATE_IP) === false) {
        return 'unknown';
    }
    if (!koshopIsTrustedProxy($remote, $trustedProxyIps)) {
        return koshopCanonicalClientIp($remote);
    }

    $cloudflareIp = trim((string)($server['HTTP_CF_CONNECTING_IP'] ?? ''));
    if (filter_var($cloudflareIp, FILTER_VALIDATE_IP) !== false) {
        return koshopCanonicalClientIp($cloudflareIp);
    }

    $forwarded = explode(',', (string)($server['HTTP_X_FORWARDED_FOR'] ?? ''));
    for ($i = count($forwarded) - 1; $i >= 0; $i--) {
        $candidate = trim($forwarded[$i]);
        if (filter_var($candidate, FILTER_VALIDATE_IP) !== false && !koshopIsTrustedProxy($candidate, $trustedProxyIps)) {
            return koshopCanonicalClientIp($candidate);
        }
    }

    return koshopCanonicalClientIp($remote);
}

// A worker may have opened an expired inode before cleanup removed it.
// Revalidate the directory entry after acquiring the lock, before counting.
function koshopRateLimitBucketMatchesPath($handle, $file) {
    clearstatcache(true, $file);
    if (is_link($file) || !is_file($file)) return false;
    $opened = fstat($handle);
    $current = @stat($file);
    return is_array($opened) && is_array($current)
        && $opened['dev'] === $current['dev'] && $opened['ino'] === $current['ino'];
}

/**
 * Fixed-window limiter. A per-key flock makes counter increments atomic across PHP-FPM workers
 * sharing the same local directory. Keys are hashed so IP/session data is not stored in filenames.
 */
function koshopRateLimitCheck($directory, $key, $limit, $windowSeconds, $now = null) {
    $now = $now === null ? time() : (int)$now;
    $limit = max(1, (int)$limit);
    $windowSeconds = max(1, (int)$windowSeconds);

    if (!is_dir($directory) && !@mkdir($directory, 0700, true) && !is_dir($directory)) {
        return array('allowed' => false, 'storage_error' => true, 'retry_after' => $windowSeconds, 'remaining' => 0);
    }
    @chmod($directory, 0700);

    $file = rtrim($directory, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . hash('sha256', (string)$key) . '.json';
    $handle = false;
    for ($attempt = 0; $attempt < 3; $attempt++) {
        clearstatcache(true, $file);
        if (is_link($file)) break;
        $opened = @fopen($file, 'c+');
        if ($opened === false) break;
        if (!flock($opened, LOCK_EX)) {
            fclose($opened);
            break;
        }
        if (koshopRateLimitBucketMatchesPath($opened, $file)) {
            $handle = $opened;
            break;
        }
        flock($opened, LOCK_UN);
        fclose($opened);
    }
    if ($handle === false) {
        return array('allowed' => false, 'storage_error' => true, 'retry_after' => $windowSeconds, 'remaining' => 0);
    }
    @chmod($file, 0600);

    rewind($handle);
    $raw = stream_get_contents($handle);
    $state = is_string($raw) ? json_decode($raw, true) : null;
    $windowStart = intdiv($now, $windowSeconds) * $windowSeconds;
    $count = is_array($state) && (int)($state['window_start'] ?? -1) === $windowStart
        ? max(0, (int)($state['count'] ?? 0))
        : 0;
    $count++;

    $payload = json_encode(array('window_start' => $windowStart, 'count' => $count));
    rewind($handle);
    $written = ftruncate($handle, 0) && fwrite($handle, $payload) === strlen($payload) && fflush($handle);
    flock($handle, LOCK_UN);
    fclose($handle);

    if (!$written) {
        return array('allowed' => false, 'storage_error' => true, 'retry_after' => $windowSeconds, 'remaining' => 0);
    }

    if (function_exists('random_int') && random_int(1, 128) === 1) {
        koshopRateLimitCleanup($directory, $now, 200);
    }

    return array(
        'allowed' => $count <= $limit,
        'storage_error' => false,
        'retry_after' => max(1, $windowStart + $windowSeconds - $now),
        'remaining' => max(0, $limit - $count),
        'count' => $count,
    );
}

/**
 * Opportunistically remove a bounded number of expired bucket files.
 */
function koshopRateLimitCleanup($directory, $now = null, $maximum = 200) {
    $now = $now === null ? time() : (int)$now;
    $handle = @opendir($directory);
    if ($handle === false) {
        return;
    }

    $checked = 0;
    while (($name = readdir($handle)) !== false && $checked < max(1, (int)$maximum)) {
        if (!preg_match('/^[a-f0-9]{64}\.json$/', $name)) {
            continue;
        }
        $checked++;
        $path = rtrim($directory, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $name;
        clearstatcache(true, $path);
        if (is_link($path) || !is_file($path)) continue;
        $modified = @filemtime($path);
        if ($modified === false || $modified >= $now - 86400) continue;

        // Never remove a bucket while a request owns its lock. Recheck both
        // identity and expiry under the lock; a queued opener will retry the
        // current path if this expired inode is removed.
        $bucket = @fopen($path, 'r+');
        if ($bucket === false) continue;
        if (flock($bucket, LOCK_EX | LOCK_NB)) {
            if (koshopRateLimitBucketMatchesPath($bucket, $path)) {
                $state = fstat($bucket);
                if (is_array($state) && $state['mtime'] < $now - 86400) @unlink($path);
            }
            flock($bucket, LOCK_UN);
        }
        fclose($bucket);
    }
    closedir($handle);
}

/**
 * Apply both an IP-wide and, when supplied, a session-specific bucket.
 */
function koshopPublicRateLimit($directory, $action, $ip, $ipLimit, $ipWindow, $sessionKey = '', $sessionLimit = null, $sessionWindow = null, $now = null) {
    $ip = koshopCanonicalClientIp($ip);
    $checks = array(
        array('key' => $action . '|ip|' . $ip, 'limit' => $ipLimit, 'window' => $ipWindow),
    );
    if ((string)$sessionKey !== '' && $sessionLimit !== null && $sessionWindow !== null) {
        $checks[] = array(
            // The caller has already verified the chat credential. Keep the
            // session budget independent of network/IP changes.
            'key' => $action . '|session|' . $sessionKey,
            'limit' => $sessionLimit,
            'window' => $sessionWindow,
        );
    }

    $retryAfter = 1;
    foreach ($checks as $check) {
        $result = koshopRateLimitCheck($directory, $check['key'], $check['limit'], $check['window'], $now);
        if (!empty($result['storage_error'])) {
            return array('allowed' => false, 'status' => 503, 'retry_after' => (int)$result['retry_after'], 'message' => '客服限流存储暂不可用');
        }
        if (!$result['allowed']) {
            $retryAfter = max($retryAfter, (int)$result['retry_after']);
            return array('allowed' => false, 'status' => 429, 'retry_after' => $retryAfter, 'message' => '操作过于频繁，请稍后重试');
        }
    }

    return array('allowed' => true, 'status' => 200, 'retry_after' => 0, 'message' => '');
}
