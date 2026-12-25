<?php
declare(strict_types=1);

/**
 * Build the set-based unread query from the fields present in the checked-in
 * Live Helper Chat lh_chat schema. The benchmark can request per-chat counts
 * and an ID ceiling; production uses the single total without a ceiling.
 */
function koshopJsonIntegerExpression(string $jsonExpression): string
{
    return "CASE
        WHEN JSON_TYPE($jsonExpression) = 'NULL' THEN 0
        WHEN JSON_TYPE($jsonExpression) IN ('ARRAY', 'OBJECT') THEN IF(JSON_LENGTH($jsonExpression) > 0, 1, 0)
        WHEN JSON_TYPE($jsonExpression) IN ('BOOLEAN', 'TRUE') AND JSON_UNQUOTE($jsonExpression) = 'true' THEN 1
        ELSE CAST(JSON_UNQUOTE($jsonExpression) AS SIGNED)
    END";
}

function koshopBuildUnreadAggregateSql(bool $perChat = false, bool $limitByChatId = false, string $scopeWhere = '', bool $groupScope = false): string
{
    $readId = "CASE WHEN JSON_VALID(c.chat_variables) THEN JSON_EXTRACT(c.chat_variables, '$.koshop_seller_read_message_id') END";
    $readAt = "CASE WHEN JSON_VALID(c.chat_variables) THEN JSON_EXTRACT(c.chat_variables, '$.koshop_seller_read_at') END";
    $idValue = koshopJsonIntegerExpression($readId);
    $atValue = koshopJsonIntegerExpression($readAt);
    $select = $groupScope ? 'c.user_id, c.dep_id, c.status, COUNT(*) AS unread_count'
        : ($perChat ? 'c.id AS chat_id, COUNT(*) AS unread_count' : 'COUNT(*) AS unread_count');
    $wherePrefix = $limitByChatId ? 'c.id <= ? AND ' : '';
    // scopeWhere is generated solely by the internal operator scope builder.
    if ($scopeWhere !== '') $wherePrefix .= '(' . $scopeWhere . ') AND ';

    return "SELECT $select
        FROM lh_chat AS c
        STRAIGHT_JOIN lh_msg AS m FORCE INDEX (chat_user_id_id)
            ON m.chat_id = c.id AND m.user_id = 0
        WHERE $wherePrefix(
            ($readId IS NOT NULL AND CAST(m.id AS SIGNED) > ($idValue))
            OR ($readId IS NULL AND $readAt IS NOT NULL AND m.time > ($atValue))
            OR ($readId IS NULL AND $readAt IS NULL AND c.user_status = 0 AND m.time > 0)
        )" . ($groupScope ? ' GROUP BY c.user_id, c.dep_id, c.status' : ($perChat ? ' GROUP BY c.id' : ''));
}

/** A failed/null/malformed query result is not evidence of zero unread. */
function koshopUnreadCountValue($value): int
{
    if (is_int($value) && $value >= 0) return $value;
    if (!is_string($value) || preg_match('/^(?:0|[1-9][0-9]*)$/D', $value) !== 1)
        throw new RuntimeException('Unread count result is unavailable or invalid');
    $max=(string)PHP_INT_MAX;
    if (strlen($value)>strlen($max)||(strlen($value)===strlen($max)&&strcmp($value,$max)>0))
        throw new RuntimeException('Unread count exceeds the native integer range');
    return (int)$value;
}

function koshopComputeUnreadAggregate(PDO $db): int
{
    $statement = $db->query(koshopBuildUnreadAggregateSql());
    if ($statement === false) throw new RuntimeException('Unread aggregate query failed');
    $value=$statement->fetchColumn();
    if ($statement->errorCode() !== null && $statement->errorCode() !== '00000')
        throw new RuntimeException('Unread aggregate fetch failed');
    return koshopUnreadCountValue($value);
}

/**
 * One grouped-result query for a restricted operator. The SQL scope is a
 * candidate filter only: aggregate by every field used in the canonical read
 * policy, then recheck each group before counting. Never share this result
 * across operators or replace a failed query with an unscoped total.
 */
function koshopComputeOperatorUnreadAggregate(PDO $db, array $operator, int $operatorId): ?int
{
    if ($operatorId <= 0 || (int)($operator['id'] ?? 0) !== $operatorId) return null;
    try {
        if ($db->getAttribute(PDO::ATTR_DRIVER_NAME) !== 'mysql') return null;
        $scope = koshopBuildOperatorChatScope($operator, $operatorId, 'c');
        $statement = $db->prepare(koshopBuildUnreadAggregateSql(false, false, $scope['where'], true));
        if (!$statement || !$statement->execute($scope['params'])) return null;
        $count = 0;
        while (($row = $statement->fetch(PDO::FETCH_ASSOC)) !== false) {
            if (koshopOperatorContextCanReadChat((object)$row, $operator)) {
                $part=koshopUnreadCountValue($row['unread_count']??null);
                if($part>PHP_INT_MAX-$count)return null;
                $count += $part;
            }
        }
        if ($statement->errorCode() !== '00000') return null;
        return $count;
    } catch (Throwable $e) {
        // Legacy schema/index or query failure: retain existing canonical
        // per-chat fallback instead of ever serving an unscoped count.
        return null;
    }
}

function koshopInvalidateUnreadTotalCache(PDO $db): bool
{
    try {
        if ($db->getAttribute(PDO::ATTR_DRIVER_NAME) !== 'mysql') return false;
        $statement = $db->prepare('UPDATE lh_koshop_unread_cache SET generation = generation + 1, refreshed_at = 0 WHERE id = 1');
        $statement->execute();
        return $statement->rowCount() > 0;
    } catch (Throwable $e) {
        // Older production databases may not have completed DB_VERSION 356 yet.
        return false;
    }
}

/**
 * Returns null when the cache schema/query is unavailable so the caller can
 * safely fall back to the existing bounded PHP scan.
 *
 * @param array|null $stats Optional benchmark diagnostics, populated in place.
 */
function koshopGetCachedUnreadTotal(PDO $db, ?int $now = null, int $lockTimeoutSeconds = 3, ?array &$stats = null): ?int
{
    $fixedNow = $now;
    $stats = array(
        'cache_hit' => false,
        'stale_fallback' => false,
        'refreshed' => false,
        'query_count' => 0,
    );

    try {
        if ($db->getAttribute(PDO::ATTR_DRIVER_NAME) !== 'mysql') return null;
        $now = $now ?? time();

        $read = $db->prepare('SELECT unread_count, refreshed_at, generation FROM lh_koshop_unread_cache WHERE id = 1');
        if (!$read || !$read->execute()) return null;
        $stats['query_count']++;
        $cached = $read->fetch(PDO::FETCH_ASSOC);
        if (!is_array($cached)) return null;

        $age = $now - (int)$cached['refreshed_at'];
        if ((int)$cached['refreshed_at'] > 0 && $age >= 0 && $age < 2) {
            $count = koshopUnreadCountValue($cached['unread_count'] ?? null);
            $stats['cache_hit'] = true;
            return $count;
        }

        $lockName = 'koshop_unread_count_refresh';
        $lock = $db->prepare('SELECT GET_LOCK(?, ?)');
        if (!$lock || !$lock->execute(array($lockName, max(0, $lockTimeoutSeconds)))) return null;
        $stats['query_count']++;
        if ((int)$lock->fetchColumn() !== 1) {
            // Invalidation or a successful refresh may have happened while
            // this caller waited. Never serve the pre-lock snapshot after an
            // explicit message/read-cursor invalidation (generation changed,
            // refreshed_at reset). The current row is the fallback authority.
            if (!$read->execute()) return null;
            $stats['query_count']++;
            $cached = $read->fetch(PDO::FETCH_ASSOC);
            if (!is_array($cached)) return null;
            $staleAge = ($fixedNow ?? time()) - (int)$cached['refreshed_at'];
            if ((int)$cached['refreshed_at'] > 0 && $staleAge >= 0 && $staleAge <= 10) {
                $count = koshopUnreadCountValue($cached['unread_count'] ?? null);
                $stats['cache_hit'] = true;
                $stats['stale_fallback'] = $staleAge >= 2;
                return $count;
            }
            return null;
        }

        try {
            // A cursor update can invalidate the row while another process is
            // computing. Compare generation before publishing; retry once.
            for ($attempt = 0; $attempt < 2; $attempt++) {
                if (!$read->execute()) return null;
                $stats['query_count']++;
                $cached = $read->fetch(PDO::FETCH_ASSOC);
                $checkNow = $fixedNow ?? time();
                if (!is_array($cached)) return null;

                $age = $checkNow - (int)$cached['refreshed_at'];
                if ((int)$cached['refreshed_at'] > 0 && $age >= 0 && $age < 2) {
                    $count = koshopUnreadCountValue($cached['unread_count'] ?? null);
                    $stats['cache_hit'] = true;
                    return $count;
                }

                $generation = (int)$cached['generation'];
                $count = koshopComputeUnreadAggregate($db);
                $stats['query_count']++;
                $write = $db->prepare('UPDATE lh_koshop_unread_cache SET unread_count = ?, refreshed_at = ?, refresh_count = refresh_count + 1 WHERE id = 1 AND generation = ?');
                $write->execute(array($count, $fixedNow ?? time(), $generation));
                $stats['query_count']++;
                if ($write->rowCount() > 0) {
                    $stats['refreshed'] = true;
                    return $count;
                }
            }
            return null;
        } finally {
            try {
                $release = $db->prepare('SELECT RELEASE_LOCK(?)');
                $release->execute(array($lockName));
                $stats['query_count']++;
            } catch (Throwable $releaseError) {
                error_log('[koshopchat] Unable to release unread cache refresh lock: ' . $releaseError->getMessage());
            }
        }
    } catch (Throwable $e) {
        if (!($e instanceof PDOException) || !in_array((string)$e->getCode(), array('42S02', '42S22'), true)) {
            error_log('[koshopchat] Shared unread cache unavailable; using legacy scan: ' . $e->getMessage());
        }
        return null;
    }
}

