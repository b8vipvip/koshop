<?php
class erLhcoreClassChat {
    public static string $mode = 'allow';

    public static function hasAccessToRead($chat): bool {
        if (self::$mode === 'throw') throw new RuntimeException('fixture permission failure');
        return self::$mode === 'allow';
    }
}
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/dashboard-access.php';

function dashboardAccessCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$chat = (object) array('id' => 7);
erLhcoreClassChat::$mode = 'allow';
dashboardAccessCheck(koshopCanReadDashboardChat($chat), 'A positive LHC permission decision must be preserved.');
erLhcoreClassChat::$mode = 'deny';
dashboardAccessCheck(!koshopCanReadDashboardChat($chat), 'A denied LHC permission decision must hide the chat.');
erLhcoreClassChat::$mode = 'throw';
dashboardAccessCheck(!koshopCanReadDashboardChat($chat), 'Permission API failures must fail closed, never expose the chat.');

echo "PASS dashboard access: allow/deny respected and permission failures fail closed.\\n";
