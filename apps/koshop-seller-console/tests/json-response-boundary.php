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
    // Run the actual seller exception boundary with the actual terminating
    // JSON wrapper. Earlier route fixtures captured thrown exceptions or
    // mocked out(), so could miss an HTTP status being overwritten.
    if($route==='seller'&&str_starts_with($scenario,'route-')){
        $classStart=strpos($source,'class KoshopIdempotencyException');
        $classEnd=strpos($source,'function koshopRequireIdempotencyKey(',$classStart);
        $catchStart=strrpos($source,'} catch (Throwable $e) {');
        $catchEnd=strpos($source,"\n\nout(array('ok' => false, 'message' => '接口不存在')",$catchStart);
        if($classStart===false||$classEnd===false||$catchStart===false||$catchEnd===false)throw new RuntimeException('Actual exception response boundary unavailable');
        eval(substr($source,$classStart,$classEnd-$classStart));
        $failure=$scenario==='route-unexpected'?new RuntimeException('SENSITIVE_FIXTURE unexpected database detail'):new KoshopIdempotencyException((int)substr($scenario,6),'controlled fixture failure');
        eval('try { throw $failure; '.substr($source,$catchStart,$catchEnd-$catchStart));
        throw new RuntimeException('Actual exception boundary did not terminate');
    }
    if($route==='buyer'&&str_starts_with($scenario,'route-')){
        $classSource=file_get_contents($root.'/public-idempotency.php');
        $classStart=strpos($classSource,'class KoshopPublicIdempotencyException');
        $classEnd=strpos($classSource,'class KoshopPublicIdempotencyReplay',$classStart);
        $catchStart=strrpos($source,'catch(Throwable $e){');
        $catchEnd=strpos($source,"pout(array('ok'=>false,'message'=>'接口不存在')",$catchStart);
        if($classStart===false||$classEnd===false||$catchStart===false||$catchEnd===false)throw new RuntimeException('Actual buyer exception boundary unavailable');
        eval(substr($classSource,$classStart,$classEnd-$classStart));
        $failure=$scenario==='route-unexpected'?new RuntimeException('SENSITIVE_FIXTURE private upstream detail'):new KoshopPublicIdempotencyException((int)substr($scenario,6),'controlled fixture failure');
        eval('try { throw $failure; } '.substr($source,$catchStart,$catchEnd-$catchStart));
        throw new RuntimeException('Actual buyer exception boundary did not terminate');
    }
    if($route==='seller'&&in_array($scenario,['history-method','flag-method'],true)){
        $action=$scenario==='history-method'?'messages':'star';
        $routeStart=strpos($source,"    if (\$action === '".$action."'".($action==='star'?" || \$action === 'pin')":")"));
        $routeEnd=$scenario==='history-method'?strpos($source,"    if (\$action === 'read') {",$routeStart):strrpos($source,'} catch (Throwable $e) {');
        if($routeStart===false||$routeEnd===false)throw new RuntimeException('Actual method guard unavailable');
        $_SERVER['REQUEST_METHOD']=$action==='messages'?'PUT':'GET';
        eval(substr($source,$routeStart,$routeEnd-$routeStart));
        throw new RuntimeException('Actual method guard did not terminate');
    }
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
        $scenarios=['ok'=>200,'forbidden'=>403,'utf8'=>503,'infinite'=>503,'recursive'=>503];
        if($route==='seller')$scenarios+=['route-400'=>400,'route-403'=>403,'route-404'=>404,'route-409'=>409,'route-503'=>503,'route-unexpected'=>500,'history-method'=>405,'flag-method'=>405];
        if($route==='buyer')$scenarios+=['route-400'=>400,'route-401'=>401,'route-403'=>403,'route-409'=>409,'route-503'=>503,'route-unexpected'=>500];
        foreach($scenarios as $scenario=>$expected){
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
            if($route==='buyer'&&$scenario==='route-unexpected'&&!str_contains($stderr,'Unexpected public chat API failure'))throw new RuntimeException('Unexpected buyer error must retain a sanitized operational diagnostic');
            if($route==='buyer'&&str_starts_with($scenario,'route-')&&$scenario!=='route-unexpected'&&$data['message']!=='controlled fixture failure')throw new RuntimeException('Controlled buyer error contract changed');
        }
    }
    echo "PASS actual buyer/seller JSON response wrappers: valid status/body, actual buyer/seller route errors and malformed payload controlled 503.\n";
}
verifyKoshopJsonResponseBoundary();
