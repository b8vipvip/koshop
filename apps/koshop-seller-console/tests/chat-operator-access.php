<?php
class erLhcoreClassModelChat {
    public const STATUS_CLOSED_CHAT = 2;
    public const STATUS_OPERATORS_CHAT = 4;
}
class OperatorFixtureUser {
    public int $id;
    public int $disabled = 0;
    public int $all_departments = 0;
    public int $cache_version = 1;
    public array $permissions = array();
    public function __construct($id, $allDepartments = 0, $permissions = array()) {
        $this->id = $id;
        $this->all_departments = $allDepartments;
        $this->permissions = $permissions;
    }
    public function hasAccessTo($module, $permission) {
        return !empty($this->permissions[$permission]);
    }
}
class erLhcoreClassModelUser {
    public static array $users = array();
    public static function fetch($id) { return self::$users[$id] ?? null; }
}
class erLhcoreClassUserDep {
    public static array $departments = array();
    public static array $readOnly = array();
    public static function getUserDepartaments($id, $version = 0) { return self::$departments[$id] ?? array(); }
    public static function getUserReadDepartments($id, $version = 0) { return self::$readOnly[$id] ?? array(); }
}
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/operator-access.php';

function operatorAccessCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function operatorFixture($id, $all = 0, $permissions = array(), $departments = array(), $readOnly = array(), $disabled = 0) {
    $user = new OperatorFixtureUser($id, $all, $permissions);
    $user->disabled = $disabled;
    erLhcoreClassModelUser::$users[$id] = $user;
    erLhcoreClassUserDep::$departments[$id] = $departments;
    erLhcoreClassUserDep::$readOnly[$id] = $readOnly;
}
function chatFixture($owner, $department, $status = 1) {
    return (object) array('user_id' => $owner, 'dep_id' => $department, 'status' => $status);
}

operatorAccessCheck(koshopOperatorIdFromRequest('17') === 17, 'A positive numeric operator ID must be accepted.');
operatorAccessCheck(koshopOperatorIdFromRequest('0') === 0 && koshopOperatorIdFromRequest('1 OR 1=1') === 0, 'Malformed operator IDs must fail closed.');

operatorFixture(10, 0, array(), array(5, 7), array(5));
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(10, 5), 10), 'An operator may read their assigned conversation.');
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(11, 5), 10), 'A different operator must not enumerate an assigned conversation.');
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0, 5), 10), 'An unassigned conversation in an assigned department is readable.');
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0, 6), 10), 'A conversation outside assigned departments must be hidden.');
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0, 5), 10), 'Read-only department membership still permits reading.');
operatorAccessCheck(!koshopOperatorCanWriteChat(chatFixture(0, 5), 10), 'Read-only department membership must block writes.');
operatorAccessCheck(koshopOperatorCanWriteChat(chatFixture(0, 7), 10), 'A writable assigned department permits writes.');

operatorFixture(20, 1, array(), array(), array());
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(21, 0), 20), 'All-department users cannot read another operator assignment without remote permission.');
operatorFixture(22, 1, array('allowopenremotechat' => true), array(), array());
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(21, 0), 22), 'Remote-chat permission allows access to another operator assignment.');
operatorFixture(23, 1, array(), array(), array());
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0, 0, 2), 23), 'Closed chats remain hidden without closed-chat permission.');
operatorFixture(24, 1, array('allowopenclosedchats' => true), array(), array());
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0, 0, 2), 24), 'Closed-chat permission allows reading closed chats.');
operatorFixture(25, 1, array(), array(), array(), 1);
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0, 0), 25), 'Disabled LHC operators must fail closed.');

$visible = koshopFilterChatsForOperator(array(chatFixture(10, 5), chatFixture(11, 5)), 10);
operatorAccessCheck(count($visible) === 1 && (int)$visible[0]->user_id === 10, 'Conversation lists must filter unauthorized chats before response serialization.');


$apiSource = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
operatorAccessCheck(is_string($apiSource) && strpos($apiSource, "require_once __DIR__ . '/operator-access.php';") !== false, 'The chat API must load the operator policy.');
operatorAccessCheck(strpos($apiSource, 'if (!$c || !koshopOperatorCanReadChat($c, $operatorId))') < strpos($apiSource, "if (" . '$action' . " === 'send-status'"), 'Missing and unauthorized conversation IDs must share a fail-closed response before every action.');
operatorAccessCheck(strpos($apiSource, 'koshopOperatorCanWriteChat($c, $operatorId)') !== false, 'Write actions must require write permission.');
operatorAccessCheck(strpos($apiSource, 'koshopFilterChatsForOperator($candidateChats, $operatorId)') !== false, 'Inbox results must be filtered before serialization.');
operatorAccessCheck(strpos($apiSource, 'koshopFilterChatsForOperator($batch, $operatorId)') !== false, 'Unread aggregates must exclude unauthorized conversations.');
operatorAccessCheck(strpos($apiSource, '$m->user_id = $operatorId;') !== false && strpos($apiSource, '$m->user_id = 1;') === false, 'Seller messages must use the authenticated mapped operator, never a hard-coded ID.');
operatorAccessCheck(strpos($apiSource, 'koshopAutoAcceptChat($c, $sellerName, $operatorId)') !== false, 'Chat auto-accept must use the mapped operator.');
operatorAccessCheck(strpos($apiSource, 'function () use ($db, $c, $id, $f, $type, $mime, $fileName, $sellerName, $thumbnailFile, $storedName, $thumbnailName, $dir, &$uploadAttached, $uploadId, $operatorId)') !== false, 'Media callback must capture the mapped operator ID.'); 
operatorAccessCheck(strpos($apiSource, 'function () use ($c, $id, $b, $sellerName, $operatorId)') !== false, 'Card callback must capture the mapped operator ID.');
operatorAccessCheck(strpos($apiSource, 'function () use ($c, $id, $content, $sellerName, $sellerAvatar, $operatorId)') !== false, 'Text callback must capture the mapped operator ID.');
operatorAccessCheck(strpos($apiSource, '$sellerName = koshopOperatorDisplayName($operatorId);') !== false, 'Seller display name must come from the mapped LHC operator, not the browser payload.');


echo "PASS seller operator authorization: mapped identity, department/owner scope, read-only writes, remote/closed permissions and fail-closed cases.\\n";
