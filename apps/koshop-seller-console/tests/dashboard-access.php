<?php
class erLhcoreClassChat {
    public static string $mode = 'allow';
    public static function hasAccessToRead($chat) {
        if (self::$mode === 'throw') throw new RuntimeException('SENSITIVE_FIXTURE permission failure');
        if (self::$mode === 'malformed-string') return 'denied';
        if (self::$mode === 'malformed-array') return ['denied'];
        if (self::$mode === 'malformed-int') return 1;
        return self::$mode === 'allow';
    }
}
class erLhcoreClassModelChat {
    public static string $mode='allow';
    public static function getList($params){
        if(self::$mode==='throw')throw new RuntimeException('SENSITIVE_FIXTURE unexpected storage internals');
        if(self::$mode==='malformed')return 'unexpected';
        return [(object)['id'=>7]];
    }
}
class erLhcoreClassTemplate {
    public array $values=[];
    public static ?self $current=null;
    public static function getInstance($name){return self::$current=new self();}
    public function set($name,$value){$this->values[$name]=$value;}
    public function fetch(){return 'synthetic-dashboard';}
}
$module=dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat';
require_once $module.'/dashboard-access.php';

function dashboardAccessCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function runDashboardFixture($module){
    $Params=['user_parameters_unordered'=>['cid'=>'7']];
    include $module.'/dashboard.php';
    return erLhcoreClassTemplate::$current->values;
}
$log=tempnam(sys_get_temp_dir(),'koshop-dashboard-log-');
$previous=ini_get('error_log');
ini_set('error_log',$log);
try{
    $chat=(object)['id'=>7];
    erLhcoreClassChat::$mode='allow';
    dashboardAccessCheck(koshopCanReadDashboardChat($chat),'A positive native boolean permission decision is preserved.');
    erLhcoreClassChat::$mode='deny';
    dashboardAccessCheck(!koshopCanReadDashboardChat($chat),'Explicit deny hides chat.');
    foreach(['malformed-string','malformed-array','malformed-int'] as $mode){
        erLhcoreClassChat::$mode=$mode;
        dashboardAccessCheck(!koshopCanReadDashboardChat($chat),'Nonboolean permission decision must fail closed: '.$mode);
    }
    erLhcoreClassChat::$mode='throw';
    dashboardAccessCheck(!koshopCanReadDashboardChat($chat),'Permission exception must fail closed.');
    erLhcoreClassChat::$mode='allow';
    $ok=runDashboardFixture($module);
    dashboardAccessCheck(count($ok['chats'])===1&&$ok['selected_chat']->id===7&&$ok['koshop_errors']===[],'Verified normal dashboard stays readable');
    foreach(['throw','malformed'] as $mode){
        erLhcoreClassModelChat::$mode=$mode;
        $failed=runDashboardFixture($module);
        dashboardAccessCheck($failed['chats']===[]&&$failed['selected_chat']===false,'Unexpected storage error must not expose a partial dashboard');
        dashboardAccessCheck($failed['koshop_errors']===['客服工作台暂不可用，请稍后重试。'],'Unexpected storage error must not expose raw exception contents');
    }
    $logged=file_get_contents($log);
    dashboardAccessCheck(!str_contains($logged,'SENSITIVE_FIXTURE')&&str_contains($logged,'dashboard chat access check failed')&&str_contains($logged,'dashboard loading failed'),
        'Dashboard diagnostics must retain safe stage names without raw private details');
}finally{
    ini_set('error_log',$previous);
    unlink($log);
}
echo "PASS actual dashboard access: strict permission decisions, fail closed, sanitized error and diagnostic.\n";
