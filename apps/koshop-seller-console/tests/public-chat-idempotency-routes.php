<?php
function publicIdempotencyRouteCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
$root = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/';
$public = file_get_contents($root . 'public.php');
$guard = file_get_contents($root . 'public-request-guard.php');
$sendStatusAnchor = <<<'SOURCE'
if($action==='send-status')
SOURCE;
$cardAnchor = <<<'SOURCE'
koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'card'
SOURCE;
$textAnchor = <<<'SOURCE'
koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'text'
SOURCE;
$mediaAnchor = <<<'SOURCE'
koshopPublicIdempotencyExecuteInTransaction($db,$id,'media'
SOURCE;
publicIdempotencyRouteCheck(strpos($public, "require_once \$koshopModuleDir . '/public-idempotency.php';") !== false,
    'Public chat must load the durable idempotency implementation.');
publicIdempotencyRouteCheck(strpos($guard, "'send-status'") !== false,
    'The explicit public action resolver must allow send-status.');
publicIdempotencyRouteCheck(strpos($public, $sendStatusAnchor) !== false
    && strpos($public, 'koshopPublicIdempotencyStatus(ezcDbInstance::get(),$id,$kind,$requestId,$hash)') !== false,
    'Status reconciliation must be scoped to the validated buyer chat session.');
publicIdempotencyRouteCheck(strpos($public, $cardAnchor) !== false,
    'Product and order cards must persist idempotency with their verified server payload.');
publicIdempotencyRouteCheck(strpos($public, $textAnchor) !== false,
    'Buyer text messages must persist idempotency transactionally.');
publicIdempotencyRouteCheck(strpos($public, $mediaAnchor) !== false,
    'Media idempotency must share the upload manifest transaction.');
publicIdempotencyRouteCheck(strpos($public, 'new KoshopPublicIdempotencyReplay($response)') !== false
    && strpos($public, 'catch(KoshopPublicIdempotencyReplay $replay)') !== false,
    'Duplicate media retries must clean the redundant upload and return the original message.');
publicIdempotencyRouteCheck(strpos($public, '$fileHash=hash_file(\'sha256\',$f[\'tmp_name\'])') !== false,
    'Media payload identity must use the uploaded file content hash.');
publicIdempotencyRouteCheck(substr_count($public,'koshopPublicReplyAuthorizer($c,$hash)')===3
    && strpos($public,'koshopPublicReplyAuthorizer($c,$hash,$verifiedOrderUserId)')!==false
    && strpos($public,'koshopPublicReplyAuthorizer($c,$hash,$verifiedUserId)')!==false,
    'Every text, card and media send/replay must authorize the current session under the transaction lock.');
$projectionSource=file_get_contents($root.'public-idempotency.php');
publicIdempotencyRouteCheck(substr_count($public,'koshopPublicPersistBuyerMessageState(ezcDbInstance::get(),$c,')===3
    &&strpos($projectionSource,'$chat->updateThis(array(\'update\'=>$columns))')!==false
    &&strpos($projectionSource,"'last_msg_id'=>(int)".'$messageId')!==false
    &&strpos($projectionSource,'Could not persist or verify buyer message projection')!==false,
    'Every buyer message kind shares the same narrow and verified activity update.');
echo "PASS public text, card, media idempotency routes and send-status reconciliation.\\n";

$productReplay=strpos($public,'koshopPublicReplayCommittedCard(ezcDbInstance::get(),$id,$requestId,$cardIntent,koshopPublicReplyAuthorizer($c,$hash))');
$productLookup=strpos($public,'$verifiedProduct=publicProductById($productId,true,$selectedProductSlug);',$productReplay);
$orderReplay=strpos($public,'koshopPublicReplayCommittedCard(ezcDbInstance::get(),$id,$requestId,$cardIntent,koshopPublicReplyAuthorizer($c,$hash,$verifiedUserId))');
$orderLookup=strpos($public,'$selectedOrder=publicOrderById($v,$verifiedUserId,$cardIntent[\'id\']);$normalized=', $orderReplay);
publicIdempotencyRouteCheck($productReplay!==false&&$productLookup!==false&&$productReplay<$productLookup
    &&$orderReplay!==false&&$orderLookup!==false&&$orderReplay<$orderLookup
    &&strpos($public,'koshopPublicReplyAuthorizer($c,$hash,$verifiedOrderUserId),$cardIntent)')!==false,
    'Existing card replay precedes mutable metadata lookup; concurrent commit checks the selected item in the normal transaction.');

// Exercise the actual native ORM fetch trait and the shared public route entry,
// not a mocked fetch implementation or a real customer session.
require_once $root.'public-idempotency.php';
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhdbtrait.php';
class ezcPersistentObjectNotFoundException extends RuntimeException {}
class ezcDbInstance {
    public static $fixture;
    public static function get(){return self::$fixture;}
}
class PublicRouteFixtureSession {
    public $mode='available';
    public function load($class,$id){
        if($this->mode==='unavailable')throw new RuntimeException('synthetic storage failure');
        if($this->mode==='missing')throw new ezcPersistentObjectNotFoundException('synthetic missing row');
        return (object)['id'=>$id,'hash'=>str_repeat('a',40),'lsync'=>0];
    }
}
class erLhcoreClassModelChat {
    use erLhcoreClassDBTrait;
    public static $fixture;
    public static function getSession(){return self::$fixture;}
}
class PublicRouteEntryResponse extends RuntimeException {
    public function __construct(public int $status){parent::__construct('captured public response');}
}
function pout($payload,$status=200){throw new PublicRouteEntryResponse((int)$status);}
function publicFixtureEntry($source,$hash){
    $start=strpos($source,'$c=erLhcoreClassModelChat::fetch(');
    // Both the old inline expression and the strict candidate begin with this
    // shared route marker, immediately after the start route.
    if($start===false)$start=strpos($source,'try{$c=erLhcoreClassModelChat::fetch(');
    $tryStart=strpos($source,'try{$c=erLhcoreClassModelChat::fetch(');
    if($tryStart!==false&&$tryStart<$start)$start=$tryStart;
    $end=strpos($source,"if(\$action==='send-status')",$start);
    publicIdempotencyRouteCheck($start!==false&&$end>$start,'Shared public chat authorization entry exists');
    $id=7;
    try{eval(substr($source,$start,$end-$start));return 200;}
    catch(PublicRouteEntryResponse $e){return $e->status;}
    catch(KoshopPublicIdempotencyException $e){return $e->httpStatus;}
}
$presenceDb=new PDO('sqlite::memory:');
$presenceDb->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
$presenceDb->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, lsync INTEGER NOT NULL)');
$presenceDb->prepare('INSERT INTO lh_chat (id,hash,lsync) VALUES (?,?,?)')->execute([7,str_repeat('a',40),0]);
ezcDbInstance::$fixture=$presenceDb;
$fixture=erLhcoreClassModelChat::$fixture=new PublicRouteFixtureSession();
$fixture->mode='unavailable';
publicIdempotencyRouteCheck(publicFixtureEntry($public,str_repeat('a',40))===503,
    'Storage unavailable must not invalidate a buyer chat or discard its uncertain send token.');
$fixture->mode='available';
publicIdempotencyRouteCheck(publicFixtureEntry($public,str_repeat('a',40))===200,'Original credential recovers');
$presenceRead=$presenceDb->query('SELECT lsync FROM lh_chat WHERE id=7')->fetchColumn();
publicIdempotencyRouteCheck(is_numeric($presenceRead)&&(int)$presenceRead>=time()-60,
    'Authenticated buyer API activity must persist a fresh LHC online-presence lease.');
publicIdempotencyRouteCheck(publicFixtureEntry($public,str_repeat('b',40))===403,'Wrong credential remains denied');
$GLOBALS['erLhcoreClassModelChat7']=(object)['id'=>7,'hash'=>str_repeat('b',40)];
publicIdempotencyRouteCheck(publicFixtureEntry($public,str_repeat('b',40))===403,'Stale cached credential remains denied');
publicIdempotencyRouteCheck(publicFixtureEntry($public,str_repeat('a',40))===200,'Current credential bypasses stale native cache');
$fixture->mode='missing';
publicIdempotencyRouteCheck(publicFixtureEntry($public,str_repeat('a',40))===403,'Confirmed missing row remains invalid');
unset($GLOBALS['erLhcoreClassModelChat7']);
echo "PASS public buyer chat entry distinguishes storage unavailable, current session and verified absence.\n";
