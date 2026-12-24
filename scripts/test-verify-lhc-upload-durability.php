<?php
require_once __DIR__.'/verify-lhc-upload-durability.php';
function durabilityExpect($condition,$message) { if (!$condition) throw new RuntimeException($message); }
$root=sys_get_temp_dir().'/.koshop-upload-durability-'.bin2hex(random_bytes(12));
mkdir($root,0700);
$original=getenv('KOSHOP_UPLOAD_DIR');
$customer=$root.'/existing-fixture-media.jpg';
file_put_contents($customer,'do not touch this fixture');
try {
    putenv('KOSHOP_UPLOAD_DIR='.$root);
    $notAuthorized=koshopVerifyLhcUploadDurability();
    durabilityExpect(!$notAuthorized['passed']&&!$notAuthorized['checks']['explicit_probe'],'No implicit probe');
    durabilityExpect(scandir($root)===array('.','..','existing-fixture-media.jpg'),'No implicit filesystem write');
    $result=koshopVerifyLhcUploadDurability(true);
    if(PHP_OS_FAMILY!=='Windows')durabilityExpect($result['passed'],'Actual isolated Linux file and directory sync succeeded');
    durabilityExpect($result['checks']['probe_removed']&&!str_contains(json_encode($result),$root),'Probe removed and path redacted');
    durabilityExpect(file_get_contents($customer)==='do not touch this fixture','Existing media is untouched');
    durabilityExpect(scandir($root)===array('.','..','existing-fixture-media.jpg'),'No probe remains on success');

    $source=file_get_contents(__DIR__.'/verify-lhc-upload-durability.php');
    eval('namespace KoshopProbeSyncFailure; use \\Throwable; use \\RuntimeException; function fsync($handle){return false;} '.substr($source,strlen('<?php')));
    $bad=\KoshopProbeSyncFailure\koshopVerifyLhcUploadDurability(true);
    durabilityExpect(!$bad['passed']&&!$bad['checks']['file_sync']&&$bad['checks']['probe_removed'],'File sync failure is not success and only own probe is removed');
    durabilityExpect(scandir($root)===array('.','..','existing-fixture-media.jpg'),'Failure cleanup leaves existing file');

    if(PHP_OS_FAMILY!=='Windows'){
        eval('namespace KoshopProbeDirectoryFailure; use \\Throwable; use \\RuntimeException; function koshopSyncMediaDirectory($dir,$message){throw new RuntimeException("injected directory sync failure");} '.substr($source,strlen('<?php')));
        $bad=\KoshopProbeDirectoryFailure\koshopVerifyLhcUploadDurability(true);
        durabilityExpect(!$bad['passed']&&$bad['checks']['file_sync']&&!$bad['checks']['linux_directory_sync']&&$bad['checks']['probe_removed']&&!$bad['checks']['cleanup_directory_sync'],'Directory sync failure blocks acceptance even if probe removal succeeded');
        durabilityExpect(scandir($root)===array('.','..','existing-fixture-media.jpg'),'Directory sync failure does not leave or remove other files');
    }
    putenv('KOSHOP_UPLOAD_DIR');
    $missing=koshopVerifyLhcUploadDurability(true);
    durabilityExpect(!$missing['passed']&&!$missing['checks']['explicit_directory'],'Missing explicit directory fails without creating a fallback');
} finally {
    if ($original===false) putenv('KOSHOP_UPLOAD_DIR'); else putenv('KOSHOP_UPLOAD_DIR='.$original);
    unlink($customer);rmdir($root);
}
echo "PASS private synthetic media durability probe, injected sync failures and cleanup.\n";
