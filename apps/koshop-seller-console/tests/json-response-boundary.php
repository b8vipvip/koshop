<?php
/** Execute the actual seller and buyer output functions in fresh CLI
 * children, because both terminate the request with exit. Synthetic only. */
function jsonResponseBoundaryModuleDir(){
    return dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat';
}
if (PHP_SAPI==='cli'&&isset($argv[1])&&$argv[1]==='--koshop-json-fixture'){
    $route=$argv[2]??'';
    $scenario=$argv[3]??'';
    $root=jsonResponseBoundaryModuleDir();
    require_once $root.'/json-response.php';
    $source=file_get_contents($root.($route==='seller'?'/api.php':'/public.php'));
    $function=$route==='seller'?'out':'pout';
    $start=strpos($source,'function '.$function.'(');
    $end=$route==='seller'?strpos($source,"\n\n".'$operatorId =',$start):strpos($source,"\nfunction pbody(",$start);
    if($start===false||$end===false||$end<=$start)throw new RuntimeException('Actual response wrapper not found');
    eval(substr($source,$start,$end-$start));
    http_response_code(200);
    register_shutdown_function(static function(){fwrite(STDERR,"\nKOSHOP_HTTP_STATUS=".http_response_code()."\n");});
    switch($scenario){
        case 'ok':$payload=['ok'=>true,'message'=>'正常/fixture'];$status=200;break;
        case 'forbidden':$payload=['ok'=>false,'message'=>'fixture denied'];$status=403;break;
        case 'utf8':$payload=['ok'=>true,'private'=>'SENSITIVE_FIXTURE'."\xff"];$status=200;break;
        case 'infinite':$payload=['ok'=>true,'count'=>INF];$status=200;break;
        case 'recursive':$payload=['ok'=>true];$payload['cycle']=&$payload;$status=200;break;
        default:throw new RuntimeException('Unknown fixture');
    }
    $function($payload,$status);
    throw new RuntimeException('Response wrapper failed to terminate');
}
function verifyKoshopJsonResponseBoundary(){
    foreach(['seller','buyer'] as $route){
        foreach(['ok'=>200,'forbidden'=>403,'utf8'=>503,'infinite'=>503,'recursive'=>503] as $scenario=>$expected){
            $child=proc_open([PHP_BINARY,'-n',__FILE__,'--koshop-json-fixture',$route,$scenario],
                [0=>['pipe','r'],1=>['pipe','w'],2=>['pipe','w']],$pipes);
            if(!is_resource($child))throw new RuntimeException('Cannot start JSON response fixture');
            fclose($pipes[0]);
            $body=stream_get_contents($pipes[1]);fclose($pipes[1]);
            $stderr=stream_get_contents($pipes[2]);fclose($pipes[2]);
            $exit=proc_close($child);
            $data=json_decode($body,true);
            if($exit!==0||!str_contains($stderr,'KOSHOP_HTTP_STATUS='.$expected."\n")||!is_array($data))
                throw new RuntimeException('Missing controlled HTTP/JSON result: '.$route.' '.$scenario);
            if($data['ok']!==($scenario==='ok')||str_contains($body,'SENSITIVE_FIXTURE')||str_contains($stderr,'SENSITIVE_FIXTURE'))
                throw new RuntimeException('Invalid or non-redacted response: '.$route.' '.$scenario);
            if($scenario==='ok'&&$data['message']!=='正常/fixture')throw new RuntimeException('Valid Unicode response changed');
        }
    }
    echo "PASS actual buyer/seller JSON response wrappers: valid status/body and malformed payload controlled 503.\n";
}
verifyKoshopJsonResponseBoundary();
