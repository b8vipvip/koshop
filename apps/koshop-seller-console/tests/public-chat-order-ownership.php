<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/identity.php';

function checkOwnership(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$valid = json_encode(array('status_code' => 0, 'data' => array('id' => 42)));
checkOwnership(koshopPublicIdentityIdFromResponse(200, $valid) === '42', 'A valid authenticated /me response must provide the verified user ID.');
checkOwnership(koshopPublicIdentityIdFromResponse(401, $valid) === null, 'An HTTP 401 response must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{invalid') === null, 'Malformed JSON must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 401, 'data' => array('id' => 42)))) === null, 'A business-level auth error must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 0, 'data' => array()))) === null, 'A response without a user ID must not establish identity.');

foreach (array(null, false, 0.5, 'error', '0abc', array()) as $invalidStatus) {
    checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => $invalidStatus, 'data' => array('id' => 42)))) === null,
        'Only a canonical successful business status may establish identity');
}
foreach (array(42.9, '4.2e1', '042', true, '-42', '42.0', array('42')) as $invalidId) {
    checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 0, 'data' => array('id' => $invalidId)))) === null,
        'An invalid decimal identifier must not be converted into a different buyer');
}
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{"status_code":"0","data":{"user":{"id":"42"}}}') === '42',
    'Canonical string status and nested decimal user ID remain supported');
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{"status_code":0,"data":{"id":9223372036854775808}}') === '9223372036854775808',
    'A large integer ID must preserve the exact value rather than overflow');

$forged = array('koshop_user_id' => '999', 'koshop_guest_order_ids' => array('order-secret'));
checkOwnership(koshopPublicOrderUserId($forged, null) === '', 'Client-supplied user ID and guest order IDs must never grant access.');
checkOwnership(koshopPublicOrderUserId($forged, array('id' => '42')) === '', 'A token for a different account must not read this chat order set.');
checkOwnership(koshopPublicOrderUserId(array('koshop_user_id' => '42'), array('id' => '42')) === '42', 'The matching verified account may read its own orders.');
checkOwnership(koshopPublicOrderUserId(array(), array('id' => '42')) === '42', 'A verified identity may bind an unbound chat session.');


class CapturedStartResponse extends RuntimeException {
    public function __construct(public array $payload, public int $status) { parent::__construct('captured start'); }
}
#[AllowDynamicProperties]
class erLhcoreClassModelChat {
    public static array $saved = [];
    public int $id = 1;
    public function saveThis() { self::$saved[] = json_decode($this->chat_variables, true); }
}
function pout($p, $status=200) { throw new CapturedStartResponse($p, (int)$status); }
function pbody($maxBytes=16384) { return ['name'=>'fixture','product'=>($GLOBALS['fixtureProduct'] ?? [])]; }
function ptext($value,$maxBytes,$fallback='') { return is_scalar($value)?trim((string)$value):$fallback; }
function purl($value,$allowRelative=true) { return (string)$value; }
function publicProductById($id) { $GLOBALS['fixtureProductLookups']++; return null; }
function enforcePublicLimit(...$args) {}
function fixtureVerifyBuyerIdentity() { return $GLOBALS['fixtureVerifiedIdentity']; }

$publicSource = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$start = strpos($publicSource, "if(\$action==='start'){");
$end = strpos($publicSource, "\n", $start);
checkOwnership($start !== false && $end !== false, 'Could not locate public start branch');
$startBranch = str_replace('koshopVerifyBuyerIdentity()', 'fixtureVerifyBuyerIdentity()', substr($publicSource, $start, $end-$start));
function runFixtureStart($startBranch, $auth, $identity) {
    $action = 'start';
    if ($auth === null) unset($_SERVER['HTTP_AUTHORIZATION']);
    else $_SERVER['HTTP_AUTHORIZATION'] = $auth;
    $GLOBALS['fixtureVerifiedIdentity'] = $identity;
    erLhcoreClassModelChat::$saved = [];
    $GLOBALS['fixtureProductLookups'] = 0;
    try { eval($startBranch); } catch (CapturedStartResponse $result) {
        return [$result->status, erLhcoreClassModelChat::$saved];
    }
    throw new RuntimeException('Expected captured response');
}
foreach ([['Bearer fixture-valid-looking', null, 503], ['invalid authorization header', null, 401], ['Bearer fixture-invalid-id', ['id'=>true], 503]] as [$auth, $identity, $status]) {
    $GLOBALS['fixtureProduct'] = ['id'=>99];
    [$actual, $saved] = runFixtureStart($startBranch, $auth, $identity);
    checkOwnership($actual === $status && $saved === [] && $GLOBALS['fixtureProductLookups'] === 0,
        'Credentials supplied without verified identity must not create a guest chat.');
}
$GLOBALS['fixtureProduct'] = [];
[$status, $guest] = runFixtureStart($startBranch, null, null);
checkOwnership($status === 200 && count($guest)===1 && $guest[0]['koshop_user_id']==='', 'Credential-free guest start must remain available.');
[$status, $buyer] = runFixtureStart($startBranch, 'Bearer fixture-verified', ['id'=>'42']);
checkOwnership($status===200 && count($buyer)===1 && $buyer[0]['koshop_user_id']==='42' && $buyer[0]['koshop_identity_verified']===1,
    'A verified buyer must create a chat carrying only the verified identity.');

echo "PASS public chat order ownership: forged IDs denied; only verified matching buyer can access orders.\\n";
