<?php
require_once __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-upstream-budget.php';
function expect($ok,$message) { if (!$ok) throw new RuntimeException($message); }

$raw='';
expect(koshopPublicAppendUpstreamChunk($raw,'abcd',8)===4&&$raw==='abcd','start chunk');
expect(koshopPublicAppendUpstreamChunk($raw,'efgh',8)===4&&$raw==='abcdefgh','exact budget');
expect(koshopPublicAppendUpstreamChunk($raw,'i',8)===0&&$raw==='abcdefgh','overflow leaves buffer unchanged');
$raw='';
expect(koshopPublicAppendUpstreamChunk($raw,str_repeat('x',9),8)===0&&$raw==='','oversized first chunk');
if (in_array('--unit-only',$argv,true)) {
    echo "PASS bounded upstream accumulator (unit only; cURL integration not run).\n";
    exit(0);
}
expect(function_exists('curl_init'),'cURL extension required for HTTP integration');

$dir=sys_get_temp_dir().'/koshop-upstream-'.bin2hex(random_bytes(8));
mkdir($dir,0700);
$router=$dir.'/router.php';
file_put_contents($router, <<<'ROUTER'
<?php
switch ($_SERVER['REQUEST_URI']) {
    case '/exact': echo str_repeat('a',32); break;
    case '/oversized': echo str_repeat('a',33); break;
    case '/truncated': header('Content-Length: 64'); echo 'partial'; break;
    case '/denied-401': http_response_code(401); header('Content-Length: 64'); echo 'partial'; break;
    case '/denied-403': http_response_code(403); header('Content-Length: 64'); echo 'partial'; break;
    case '/redirect': header('Location: /exact',true,302); echo 'redirect'; break;
    case '/error': http_response_code(503); echo 'unavailable'; break;
    default: echo 'ready';
}
ROUTER
);
$server=null;
$socket=stream_socket_server('tcp://127.0.0.1:0',$errno,$errstr);
expect(is_resource($socket),'reserve local fixture port');
$address=stream_socket_get_name($socket,false);
fclose($socket);
try {
    $server=proc_open(array(PHP_BINARY,'-S',$address,$router),
        array(0=>array('pipe','r'),1=>array('file',$dir.'/stdout','a'),2=>array('file',$dir.'/stderr','a')),$pipes,$dir);
    expect(is_resource($server),'start local fixture');
    fclose($pipes[0]);
    $ready=false;
    for ($i=0;$i<100;$i++) {
        $probe=@stream_socket_client('tcp://'.$address,$e,$s,0.05);
        if (is_resource($probe)) { fclose($probe);$ready=true;break; }
        usleep(20000);
    }
    expect($ready,'fixture ready');
    $get=static function($path) use($address) {
        return koshopPublicFetchDujiaoResponse('http://'.$address.$path,'Bearer synthetic',3,32);
    };
    $exact=$get('/exact');
    expect($exact===array('status'=>200,'raw'=>str_repeat('a',32)),'complete exact budget');
    expect($get('/oversized')===null,'oversized response rejected entirely');
    expect($get('/truncated')===null,'truncated transfer cannot authenticate');
    foreach([401,403] as $status){
        expect($get('/denied-'.$status)===null,'Generic response helper must still require a complete transfer');
        $denial=koshopPublicFetchDujiaoResponse('http://'.$address.'/denied-'.$status,'Bearer synthetic',3,32,true);
        expect($denial===array('status'=>$status,'raw'=>''),'Identity opt-in retains only definitive denial, never partial body');
    }
    expect(koshopPublicFetchDujiaoResponse('http://'.$address.'/truncated','Bearer synthetic',3,32,true)===null,'Truncated successful response is unavailable even for identity');

    expect($get('/redirect')===array('status'=>302,'raw'=>'redirect'),'redirect not followed');
    expect($get('/error')===array('status'=>503,'raw'=>'unavailable'),'business parser receives original HTTP status');
    expect($get('/exact')===$exact,'success after overflow/truncation');
    echo "PASS actual local cURL bounded upstream response, truncation and redirect fixtures.\n";
} finally {
    if (is_resource($server)) { proc_terminate($server);proc_close($server); }
    foreach(array($router,$dir.'/stdout',$dir.'/stderr') as $file) if (is_file($file)) unlink($file);
    rmdir($dir);
}
