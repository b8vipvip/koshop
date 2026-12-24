<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-media-upload.php';

function publicMediaCheck($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$db = new PDO('sqlite::memory:');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec('CREATE TABLE lh_koshop_media_uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    upload_id TEXT NOT NULL UNIQUE,
    chat_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    thumbnail_name TEXT NULL,
    state INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
)');
$db->exec('CREATE TABLE buyer_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)');
$dir = sys_get_temp_dir() . '/koshop-public-media-' . bin2hex(random_bytes(8));
mkdir($dir, 0750, true);

try {
    // Successful request: message and attached manifest commit together.
    $name = str_repeat('a', 40) . '.jpg';
    $uploadId = koshopRegisterMediaUpload($db, 7, 'buyer-success', $name, null, time(), $dir);
    file_put_contents($dir . '/' . $name, 'image-bytes');
    $messageId = koshopPersistPublicMediaUpload($db, $dir, $uploadId, function () use ($db) {
        $db->exec("INSERT INTO buyer_messages(body) VALUES ('persisted')");
        return (int)$db->lastInsertId();
    });
    publicMediaCheck($messageId === 1, 'Successful buyer message must be persisted.');
    publicMediaCheck(koshopMediaUploadState($db, $uploadId) === 1, 'Successful upload manifest must be attached.');
    publicMediaCheck(is_file($dir . '/' . $name), 'Attached media must remain on disk.');
    publicMediaCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($uploadId)), 'Attached upload guard must be removed.');

    // Failed message persistence: rollback and remove only manifest-owned files.
    $failedName = str_repeat('b', 40) . '.mp4';
    $failedId = koshopRegisterMediaUpload($db, 7, 'buyer-failure', $failedName, null, time(), $dir);
    file_put_contents($dir . '/' . $failedName, 'video-bytes');
    try {
        koshopPersistPublicMediaUpload($db, $dir, $failedId, function () {
            throw new RuntimeException('simulated message insert failure');
        });
        throw new RuntimeException('Expected failed persistence to throw.');
    } catch (RuntimeException $e) {
        publicMediaCheck($e->getMessage() === 'simulated message insert failure', 'Original persistence error must be preserved.');
    }
    publicMediaCheck(koshopMediaUploadState($db, $failedId) === null, 'Failed upload manifest must be removed after safe recovery.');
    publicMediaCheck(!file_exists($dir . '/' . $failedName), 'Failed upload file must be removed.');
    publicMediaCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($failedId)), 'Failed upload guard must be removed.');

    // Simulate process death after file move but before message transaction.
    $staleName = str_repeat('c', 40) . '.webp';
    $staleId = koshopRegisterMediaUpload($db, 7, 'buyer-process-death', $staleName, null, time(), $dir);
    file_put_contents($dir . '/' . $staleName, 'orphaned-by-process-death');
    $cleanup = koshopCleanupStaleMediaUploads($db, $dir, time() + 90000, 3600, 100);
    publicMediaCheck($cleanup['removed_rows'] === 1, 'Stale pending buyer manifest must be reclaimed.');
    publicMediaCheck(koshopMediaUploadState($db, $staleId) === null, 'Process-death manifest must be deleted after safe cleanup.');
    publicMediaCheck(!file_exists($dir . '/' . $staleName), 'Process-death orphan must be removed.');
    publicMediaCheck(!file_exists($dir . '/' . koshopMediaUploadGuardName($staleId)), 'Process-death guard must be removed.');

    echo "PASS public buyer media upload recovery: commit, rollback, and stale process-death cleanup." . PHP_EOL;
} finally {
    foreach (glob($dir . '/*') ?: array() as $path) if (is_file($path)) unlink($path);
    foreach (glob($dir . '/.*') ?: array() as $path) if (is_file($path)) unlink($path);
    rmdir($dir);
}


class BuyerMediaTxnFaultPDO extends PDO {
    public string $fault='';
    public function beginTransaction(): bool {
        if($this->fault==='begin-false')return false;
        return parent::beginTransaction();
    }
    public function commit(): bool {
        if($this->fault==='commit-false')return false;
        if($this->fault==='committed-false'){parent::commit();return false;}
        return parent::commit();
    }
    public function rollBack(): bool {
        if($this->fault==='rollback-throw')throw new RuntimeException('fixture rollback failed');
        if($this->fault==='rollback-false')return false;
        return parent::rollBack();
    }
    public function fixtureRollback(): bool{return parent::rollBack();}
}

foreach(['begin-false','commit-false','committed-false','rollback-throw','rollback-false'] as $fault){
    $tx=new BuyerMediaTxnFaultPDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $tx->exec('CREATE TABLE lh_koshop_media_uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,upload_id TEXT NOT NULL UNIQUE,chat_id INTEGER NOT NULL,request_id TEXT NOT NULL,file_name TEXT NOT NULL,thumbnail_name TEXT,state INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
    $tx->exec('CREATE TABLE buyer_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT NOT NULL)');
    $dir=sys_get_temp_dir().'/koshop-buyer-txn-fault-'.bin2hex(random_bytes(8));mkdir($dir,0750,true);
    try{
        $name=str_repeat('e',40).'.jpg';
        $uploadId=koshopRegisterMediaUpload($tx,7,'buyer-fault-fixture',$name,null,time(),$dir);
        file_put_contents($dir.'/'.$name,'synthetic media');
        $guard=$dir.'/'.koshopMediaUploadGuardName($uploadId);$writes=0;
        $tx->fault=$fault;
        try{
            koshopPersistPublicMediaUpload($tx,$dir,$uploadId,function()use($tx,&$writes,$fault){
                $writes++;$tx->exec("INSERT INTO buyer_messages(body) VALUES('fixture')");
                if(str_starts_with($fault,'rollback'))throw new RuntimeException('original media persistence error');
                return 1;
            });
            throw new RuntimeException('False media transaction result accepted as success');
        }catch(RuntimeException $e){
            if(str_starts_with($fault,'rollback'))publicMediaCheck($e->getMessage()==='original media persistence error','Original media failure must survive rollback error');
            else publicMediaCheck(strpos($e->getMessage(),'transaction did not start')!==false||strpos($e->getMessage(),'commit could not be confirmed')!==false,'Unconfirmed transaction cannot report success');
        }
        if($fault==='begin-false')publicMediaCheck($writes===0,'Failed media begin never calls message persistence');
        if(str_starts_with($fault,'rollback')){
            publicMediaCheck($tx->inTransaction()&&is_file($dir.'/'.$name)&&is_file($guard),'Unknown rollback preserves guarded manifest/files');
            $tx->fixtureRollback();$tx->fault='';
            publicMediaCheck(koshopRecoverFailedMediaUpload($tx,$dir,$uploadId),'Verified later rollback can recover the orphan');
        }
        if($fault==='committed-false'){
            publicMediaCheck(koshopMediaUploadState($tx,$uploadId)===1&&is_file($dir.'/'.$name),'Verified committed media must never be deleted after lost acknowledgment');
            publicMediaCheck((int)$tx->query('SELECT COUNT(*) FROM buyer_messages')->fetchColumn()===1,'Real commit retains message');
        }else{
            publicMediaCheck(koshopMediaUploadState($tx,$uploadId)===null&&!is_file($dir.'/'.$name)&&!file_exists($guard),'Verified failed transaction safely recovers orphan');
            publicMediaCheck((int)$tx->query('SELECT COUNT(*) FROM buyer_messages')->fetchColumn()===0,'Failed transaction leaves no message');
        }
    }finally{
        if($tx->inTransaction())$tx->fixtureRollback();
        foreach(glob($dir.'/{,.}*',GLOB_BRACE)?:[] as $path)if(is_file($path))unlink($path);
        rmdir($dir);
    }
}
echo "PASS buyer media false transaction results and deferred rollback recovery.\n";
