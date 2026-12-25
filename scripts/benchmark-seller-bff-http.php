<?php
declare(strict_types=1);

// Only the disposable, locally seeded CI database is supported. This is not
// a production migration, LHC endpoint, or tool for accessing seller data.
const FIXTURE_DSN = 'mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4';
if (getenv('KOSHOP_BENCH_HTTP_FIXTURE') !== '1' || getenv('KOSHOP_BENCH_DSN') !== FIXTURE_DSN) {
    throw new RuntimeException('Expected isolated CI fixture');
}
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/operator-access.php';
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-query-plan.php';
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php';

final class ezcDbInstance {
    public static PDO $connection;
    public static function get(): PDO { return self::$connection; }
}
function fixtureOperator(int $id): array {
    return ['id'=>$id,'all_departments'=>0,'departments'=>[$id%4+1],
        'allow_open_remote'=>$id%2===0,'allow_open_closed'=>$id%3===0];
}
function emit(array $result): void {
    echo json_encode($result, JSON_THROW_ON_ERROR).PHP_EOL;
}
$db = new PDO(FIXTURE_DSN, (string)getenv('KOSHOP_BENCH_USER'), (string)getenv('KOSHOP_BENCH_PASSWORD'), [
    PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC,
    PDO::ATTR_EMULATE_PREPARES=>false,
]);
ezcDbInstance::$connection=$db;
if ($db->query('SELECT DATABASE()')->fetchColumn() !== 'koshop_bench') {
    throw new RuntimeException('Unexpected fixture database');
}
$mode=$argv[1]??'';
if ($mode==='prepare') {
    $shape=$db->query('SELECT COUNT(*) AS n, MIN(id) AS lo, MAX(id) AS hi,
        SUM(user_id<>IF(MOD(id,5)=0,0,MOD(id,16)+1) OR dep_id<>MOD(id,5)
          OR status<>IF(MOD(id,7)=0,2,IF(MOD(id,11)=0,4,1))) AS wrong FROM lh_chat')->fetch();
    if ((int)$shape['n']!==100000 || (int)$shape['lo']!==1 || (int)$shape['hi']!==100000 || (int)$shape['wrong']!==0 ||
        (int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()!==400000) {
        throw new RuntimeException('Expected exact synthetic scope-seed');
    }
    // Reproduce relevant live inbox columns/indices from the checked-in
    // LHC install schema. The existing seed only models unread aggregation.
    $db->exec('ALTER TABLE lh_chat ADD COLUMN last_msg_id INT NOT NULL DEFAULT 0,
        ADD KEY status_user_id (status,user_id), ADD KEY dep_id (dep_id),
        ADD KEY status (status), ADD KEY dep_id_status (dep_id,status)');
    $db->exec('UPDATE lh_chat SET last_msg_id=id*4');
    $db->query('ANALYZE TABLE lh_chat')->fetchAll();
    $expected=[];
    for ($operatorId=1;$operatorId<=16;$operatorId++) {
        $count=0;$ids=[];
        for ($id=100000;$id>=1;$id--) {
            $dep=$id%5;$owner=$dep===0?0:$id%16+1;
            $status=$id%7===0?2:($id%11===0?4:1);
            // Independent oracle from the deterministic fixture, not the
            // production scope SQL or the read-permission implementation.
            $allowed=($status!==2 || $operatorId%3===0) &&
                ($dep===0 || $owner===$operatorId ||
                 ($dep===$operatorId%4+1 && ($operatorId%2===0 || $status===4 || $owner===0)));
            if (!$allowed) continue;
            $count+=match($id%4){0=>0,3=>2,default=>1};
            if ($status<2 && count($ids)<100) $ids[]=$id;
        }
        $expected[$operatorId]=['count'=>$count,'ids'=>$ids];
    }
    emit(['datasetChats'=>100000,'operators'=>$expected]);exit;
}
$operatorId=filter_var($argv[2]??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1,'max_range'=>16]]);
if ($operatorId===false || !in_array($mode,['unread','conversations'],true)) {
    throw new RuntimeException('Unexpected fixture request');
}
$operator=fixtureOperator($operatorId);$start=hrtime(true);
if ($mode==='unread') {
    $count=koshopComputeOperatorUnreadAggregate($db,$operator,$operatorId);
    if ($count===null) throw new RuntimeException('Grouped unread query failed');
    $body=['ok'=>true,'count'=>$count];
} else {
    $ids=koshopGetOperatorLiveChatIds($operator,$operatorId,false,100);
    $items=[];
    if ($ids) {
        $stmt=$db->prepare('SELECT id,user_id,dep_id,status FROM lh_chat WHERE id IN ('.implode(',',array_fill(0,count($ids),'?')).')');
        $stmt->execute($ids);
        $rows=[];
        while ($row=$stmt->fetch(PDO::FETCH_ASSOC)) $rows[(int)$row['id']]=$row;
        foreach ($ids as $id) {
            $row=$rows[$id]??null;
            if (!$row || (int)$row['status']>=2 || !koshopOperatorContextCanReadChat((object)$row,$operator))
                throw new RuntimeException('Unexpected live inbox projection');
            $items[]=['id'=>$id];
        }
    }
    $body=['ok'=>true,'items'=>$items,'pagination'=>['page'=>1,'pageSize'=>100,'candidateLimit'=>100,
        'total'=>count($items),'availableTotal'=>count($items),'truncated'=>count($items)===100]];
}
emit(['body'=>$body,'sqlMs'=>(hrtime(true)-$start)/1000000]);
