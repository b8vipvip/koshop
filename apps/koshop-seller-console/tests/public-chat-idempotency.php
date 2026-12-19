<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';

function publicIdempotencyCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function publicIdempotencyFixture(PDO $db): void {
    $db->exec("CREATE TABLE lh_koshop_message_idempotency (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id INTEGER NOT NULL,
        action VARCHAR(16) NOT NULL,
        request_id VARCHAR(128) NOT NULL,
        payload_hash CHAR(64) NOT NULL,
        message_id INTEGER NOT NULL DEFAULT 0,
        response_json TEXT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(chat_id, action, request_id)
    )");
}
$db = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
publicIdempotencyFixture($db);
$payload = array('content' => 'same text');
$hash = koshopPublicIdempotencyPayloadHash('text', $payload);
$writes = 0;
$create = function () use (&$writes) {
    $writes++;
    return array('ok' => true, 'message' => array('id' => 101, 'content' => 'same text'));
};
$first = koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000001', $hash, $create);
publicIdempotencyCheck($first['message']['id'] === 101 && $writes === 1, 'First request must create and persist exactly one message.');
// Simulate a committed write whose HTTP response was lost: retry must return the stored response.
$replay = koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000001', $hash, function () use (&$writes) {
    $writes++;
    return array('ok' => true, 'message' => array('id' => 999));
});
publicIdempotencyCheck(!empty($replay['idempotentReplay']) && $replay['message']['id'] === 101 && $writes === 1,
    'A retry after commit must return the original result without a second write.');
$status = koshopPublicIdempotencyStatus($db, 7, 'text', 'request-id-00000001');
publicIdempotencyCheck($status['status'] === 'committed' && $status['message']['id'] === 101,
    'Status lookup must reconcile a committed but unacknowledged request.');
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db, 7, 'text', 'request-id-00000002')['status'] === 'not_found',
    'Status lookup must distinguish requests that never committed.');

$second = koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000002', $hash, function () {
    return array('ok' => true, 'message' => array('id' => 102, 'content' => 'same text'));
});
publicIdempotencyCheck($second['message']['id'] === 102, 'A different request ID must allow intentionally identical content.');
$card = koshopPublicIdempotencyExecute($db, 7, 'card', 'request-id-00000001', koshopPublicIdempotencyPayloadHash('card', array('sku' => 1)), function () {
    return array('ok' => true, 'message' => array('id' => 103));
});
publicIdempotencyCheck($card['message']['id'] === 103, 'Request IDs must be scoped by action kind.');

try {
    koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000001', koshopPublicIdempotencyPayloadHash('text', array('content' => 'different')), function () {
        return array('ok' => true, 'message' => array('id' => 104));
    });
    throw new RuntimeException('Reusing an ID for different content must return 409.');
} catch (KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus === 409, 'Payload mismatch must return HTTP 409.');
}

try {
    koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000003', $hash, function () {
        throw new RuntimeException('simulated process failure before commit');
    });
    throw new RuntimeException('The simulated write failure must propagate.');
} catch (RuntimeException $e) {
    publicIdempotencyCheck($e->getMessage() === 'simulated process failure before commit', 'Unexpected failure while testing rollback.');
}
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db, 7, 'text', 'request-id-00000003')['status'] === 'not_found',
    'A rolled-back operation must not leave a durable processing record.');

$db->prepare('INSERT INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)')->execute(array(7, 'public_media', 'request-id-00000004', $hash, time(), time()));
$mediaHash = koshopPublicIdempotencyPayloadHash('media', array('fileHash' => 'abc123'));
$db->beginTransaction();
$media = koshopPublicIdempotencyExecuteInTransaction($db, 7, 'media', 'request-id-00000005', $mediaHash, function () {
    return array('ok' => true, 'message' => array('id' => 105, 'type' => 'image'));
});
$db->commit();
publicIdempotencyCheck($media['message']['id'] === 105
    && koshopPublicIdempotencyStatus($db, 7, 'media', 'request-id-00000005')['status'] === 'committed',
    'Media idempotency must work inside the upload manifest transaction.');
$db->beginTransaction();
$mediaReplay = koshopPublicIdempotencyExecuteInTransaction($db, 7, 'media', 'request-id-00000005', $mediaHash, function () {
    throw new RuntimeException('A media replay must never write a second message.');
});
$db->rollBack();
publicIdempotencyCheck(!empty($mediaReplay['idempotentReplay']) && $mediaReplay['message']['id'] === 105,
    'Media retries inside an active upload transaction must return the original response.');
$missingDb = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
try {
    koshopPublicIdempotencyExecute($missingDb, 7, 'text', 'request-id-00000006', $hash, $create);
    throw new RuntimeException('A missing idempotency table must fail closed.');
} catch (KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus === 503, 'Missing idempotency migration must return HTTP 503.');
}

publicIdempotencyCheck(koshopPublicIdempotencyStatus($db, 7, 'media', 'request-id-00000004')['status'] === 'processing',
    'Status lookup must report an existing in-flight record without guessing success.');

try {
    koshopPublicRequireIdempotencyKey('bad');
    throw new RuntimeException('Invalid request IDs must be rejected.');
} catch (KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus === 400, 'Invalid request ID must return HTTP 400.');
}

echo "PASS public message idempotency: replay, payload mismatch, same-content distinct IDs, rollback and status reconciliation.\\n";
