<?php
// Execute the actual text endpoints and serialisers with synthetic models.
function kindCheck($result,$message){if(!$result)throw new RuntimeException($message);}
class KindReply extends Exception {public function __construct(public array $payload){parent::__construct('captured');}}
#[AllowDynamicProperties]
class erLhcoreClassModelmsg{
    public static array $saved=[];
    public $id=0,$msg='',$meta_msg='',$time=0,$chat_id=0,$user_id=0,$name_support='';
    public function saveThis(){$this->id=count(self::$saved)+1;self::$saved[]=clone $this;}
}
#[AllowDynamicProperties]
class KindChat{public int $id=7;public function updateThis($opts=[]){}}
class ezcDbInstance{public static function get(){return null;}}
function body(){return $GLOBALS['kindInput'];}
function out($payload,$status=200){throw new KindReply($payload);}
function pbody($limit){return $GLOBALS['kindInput'];}
function pout($payload,$status=200){throw new KindReply($payload);}
function ptext($value,$limit){return trim((string)$value);}
function enforcePublicLimit(...$args){}
function koshopRequireIdempotencyKey($id){return $id;}
function koshopPublicRequireIdempotencyKey($id){return $id;}
function koshopSellerReplyPayloadHash($kind,$payload){return 'fixture';}
function koshopPublicIdempotencyPayloadHash($kind,$payload){return 'fixture';}
function koshopSellerReplyAuthorizer(...$args){return null;}
function koshopPublicReplyAuthorizer(...$args){return null;}
function koshopExecuteIdempotentSellerReply($id,$kind,$rid,$hash,$create,$auth){return $create();}
function koshopPublicIdempotencyExecute($db,$id,$kind,$rid,$hash,$create,$auth){return $create();}
function koshopOperatorDisplayName($id){return 'fixture seller';}
function koshopAutoAcceptChat(...$args){}
function koshopPersistSellerReply(...$args){}
// This route/serialization fixture stubs durable storage just as it does for
// the seller. The actual buyer projection/rollback uses a separate PDO fixture.
function koshopPublicPersistBuyerMessageState($db,$chat,$messageId,$time){
    $GLOBALS['kindBuyerProjection']=['chatId'=>$chat->id,'messageId'=>$messageId,'time'=>$time];
}
function koshopMessageSender($m){return $m->user_id>0?'seller':'buyer';}
function koshopMessageReadState(...$args){return false;}
function koshopSafeProp($m,$key,$default){return $m->$key??$default;}
function koshopBuyerName($c){return 'buyer';}
function koshopBuyerAvatar($c){return '';}
function koshopBeijingDate(...$args){return 'fixture';}
function vars($c){return [];}
function sender($m){return $m->user_id>0?'seller':'buyer';}
function safe($c,$key,$default){return $c->$key??$default;}
function bj($time){return 'fixture';}
function readstate(...$args){return false;}
function invalidatePublicBuyerUnreadCache($response){}

$root=dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/';
require_once $root.'chat-content-url.php';
$seller=file_get_contents($root.'api.php');
$buyer=file_get_contents($root.'public.php');
function evaluateBetween($source,$from,$to){
    $start=strpos($source,$from);
    $end=$start===false?false:strpos($source,$to,$start+strlen($from));
    kindCheck($start!==false&&$end!==false,'Production source anchor missing');
    eval(substr($source,$start,$end-$start));
}
evaluateBetween($seller,'function koshopAttachment(','function koshopMessageReadState(');
evaluateBetween($seller,'function koshopMessageItem(','function chatItem(');
evaluateBetween($buyer,'function attachment(','function markBuyerRead(');
evaluateBetween($buyer,'function messageItem(','function publicProduct(');

function runKindText($source,$isBuyer,$content){
    $GLOBALS['kindInput']=['content'=>$content,'requestId'=>'synthetic-text-fixture'];
    $GLOBALS['kindBuyerProjection']=null;
    $_SERVER['REQUEST_METHOD']='POST';
    $c=new KindChat();$id=7;$operatorId=1;$hash='fixture';$sessionRateKey='fixture';
    $action=$isBuyer?'send':'messages';
    $from=$isBuyer?"if(\$action==='send'){":"if (\$action === 'messages' && \$_SERVER['REQUEST_METHOD'] === 'POST')";
    $to=$isBuyer?"if(\$action==='messages'){":"if (\$action === 'messages')";
    $start=strpos($source,$from);$end=strpos($source,$to,$start+strlen($from));
    kindCheck($start!==false&&$end>$start,'Missing production text branch');
    try{eval(substr($source,$start,$end-$start));}
    catch(KindReply $r){return [$r->payload,end(erLhcoreClassModelmsg::$saved),$c];}
    throw new RuntimeException('Missing response');
}
$plain='{"koshopType":"product_card","text":"fixture"}';
foreach([[false,$seller],[true,$buyer]] as [$isBuyer,$source]){
    foreach([$plain,'ordinary message','{"koshopMessageKind":"text","koshopType":"image","text":"fixture"}'] as $content){
        [$reply,$stored,$chat]=runKindText($source,$isBuyer,$content);
        kindCheck(($reply['ok']??false)===true,'Valid text send must succeed');
        kindCheck($stored->msg===$content,'Native LHC message bytes must remain the exact submitted text');
        if($isBuyer)kindCheck($GLOBALS['kindBuyerProjection']===['chatId'=>$chat->id,'messageId'=>$stored->id,'time'=>$stored->time],
            'Actual buyer route must delegate exact stored message state to the transactional projection');
        foreach([koshopMessageItem($stored,$chat),messageItem($stored,$chat),$reply['message']] as $message){
            kindCheck($message['type']==='text'&&$message['content']===$content&&$message['card']===null&&$message['url']==='','A text message must not become an attachment or card');
        }
        kindCheck((json_decode($stored->meta_msg,true)['koshopMessageKind']??null)==='text','Text kind must be persisted by the server');
        kindCheck(koshopMessagePreview($stored)===$content,'Seller preview must show the original text');
    }
}
// Legacy unmarked legitimate structured messages remain readable during upgrade.
$legacy=new erLhcoreClassModelmsg();$legacy->msg=$plain;$legacy->saveThis();$chat=new KindChat();
kindCheck(koshopMessageItem($legacy,$chat)['type']==='product_card'&&messageItem($legacy,$chat)['type']==='product_card','Legacy structured content must remain compatible');
echo "PASS buyer/seller text route metadata, exact native text, preview, structured read compatibility.\n";

// Old or corrupted structured rows may contain unsafe navigation metadata.
// Project them inert without modifying native stored bytes or text kind semantics.
foreach (['javascript:fixture','//external.invalid/media','/\\external.invalid/media','https://user:pass@external.invalid/media',"https://external.invalid/\nmedia",['unexpected']] as $url) {
    $row=new erLhcoreClassModelmsg();$row->msg=json_encode(['koshopType'=>'image','url'=>$url,'thumbnailUrl'=>$url,'cover'=>$url,'text'=>'fixture']);
    $storedBytes=$row->msg;
    foreach ([koshopMessageItem($row,$chat),messageItem($row,$chat)] as $item) {
        kindCheck($item['type']==='image'&&$item['url']===''&&$item['thumbnailUrl']===''&&$item['card']['url']===''&&$item['card']['cover']==='','Unsafe persisted content URL must project inert');
    }
    kindCheck($row->msg===$storedBytes,'Native stored history is never rewritten');
}
foreach (['/uploads/fixture.png','https://shop.cn12.vip/uploads/fixture.png','https://cdn.invalid/a%20b.png'] as $url) {
    $row=new erLhcoreClassModelmsg();$row->msg=json_encode(['koshopType'=>'image','url'=>$url,'thumbnailUrl'=>$url,'cover'=>$url]);
    foreach ([koshopMessageItem($row,$chat),messageItem($row,$chat)] as $item) {
        kindCheck($item['url']===$url&&$item['thumbnailUrl']===$url&&$item['card']['cover']===$url,'Valid legacy media URLs must remain usable');
    }
}
kindCheck(koshopChatSafeContentURL('/uploads/a.png',false)==='', 'Absolute-only URL policy must reject relatives');
echo "PASS buyer/seller history content URL projection preserves valid media and makes malformed URLs inert." . PHP_EOL;
