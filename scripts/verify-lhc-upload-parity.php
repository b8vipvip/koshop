<?php
/**
 * Read-only upload directory parity evidence. Include from the actual
 * authorized PHP-FPM runtime and media reconciliation CLI; never expose
 * as a public diagnostic endpoint. No customer files are opened or changed.
 */
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';

function koshopMountInfoPath($value) {
    return strtr($value, array('\040'=>' ', '\011'=>"\t", '\012'=>"\n", '\134'=>'\\'));
}

function koshopFindUploadMount($canonicalPath, $mountInfo) {
    $best = array();
    $length = -1;
    foreach (explode("\n", $mountInfo) as $line) {
        $parts=explode(' - ', $line, 2);
        if (count($parts)!==2) continue;
        $left=explode(' ', $parts[0]);
        $right=explode(' ', $parts[1]);
        if (count($left)<6 || count($right)<3 || preg_match('/^[0-9]+:[0-9]+$/D',$left[2])!==1) continue;
        $mount=koshopMountInfoPath($left[4]);
        if ($mount!== '/' && $canonicalPath!==$mount && strpos($canonicalPath,$mount.'/')!==0) continue;
        $size=strlen($mount);
        if ($size<$length) continue;
        if ($size>$length) { $best=array(); $length=$size; }
        // IDs are namespace-local, so compare the filesystem identity, root,
        // mountpoint and source, not numeric namespace-specific mount IDs.
        $best[]=array($left[2],koshopMountInfoPath($left[3]),$mount,$right[0],koshopMountInfoPath($right[1]));
    }
    return count($best)===1 ? $best[0] : null;
}

function koshopVerifyLhcUploadParity($comparisonKey) {
    $checks=array('private_comparison_key'=>is_string($comparisonKey)&&strlen($comparisonKey)>=32,
                  'explicit_directory'=>false,'directory_metadata'=>false,'linux_mount_identity'=>false,'host_boot_identity'=>false);
    $canonicalPath=null; $metadata=null; $mount=null; $boot=null;
    try {
        // Use the identical explicit resolver as the cleanup CLI. A web
        // worker using a fallback directory is not sufficient for rollout.
        $canonicalPath=koshopResolveConfiguredMediaUploadDirectory();
        $checks['explicit_directory']=true;
        clearstatcache(true,$canonicalPath);
        $metadata=@stat($canonicalPath);
        $checks['directory_metadata']=is_array($metadata)&&is_int($metadata['dev']??null)&&
            is_int($metadata['ino']??null)&&$metadata['ino']>0&&is_dir($canonicalPath);
        $info=@file_get_contents('/proc/self/mountinfo');
        if (is_string($info)) $mount=koshopFindUploadMount($canonicalPath,$info);
        $checks['linux_mount_identity']=is_array($mount);
        $boot=@file_get_contents('/proc/sys/kernel/random/boot_id');
        $boot=is_string($boot)?trim($boot):null;
        $checks['host_boot_identity']=is_string($boot)&&preg_match('/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/Di',$boot)===1;
    } catch (Throwable $e) {
        // Unavailable metadata must not become a successful parity check.
    }
    $passed=!in_array(false,$checks,true);
    $fingerprint=null;
    if ($passed) {
        $encoded=json_encode(array('koshop-upload-mount-v1',$boot,$canonicalPath,(string)$metadata['dev'],(string)$metadata['ino'],$mount));
        if (!is_string($encoded)) { $checks['metadata_encoding']=false; $passed=false; }
        else $fingerprint=hash_hmac('sha256',$encoded,$comparisonKey);
    }
    return array('schema'=>'koshop-lhc-upload-parity-v1','sapi'=>PHP_SAPI,
        'passed'=>$passed,'checks'=>$checks,'uploadComparisonFingerprint'=>$fingerprint,
        'limitations'=>array('Compare independently collected PHP-FPM and media CLI evidence on the same intended host with the same private comparison key.',
            'A matching fingerprint does not certify media write access, cleanup success, database parity, backup or production deployment.'));
}

if (PHP_SAPI==='cli'&&isset($_SERVER['SCRIPT_FILENAME'])&&realpath($_SERVER['SCRIPT_FILENAME'])===__FILE__) {
    fwrite(STDERR,"Include this helper privately in the authorized runtime. See docs/deploy/LHC_SCHEMA_ACCEPTANCE.md.\n");
    exit(2);
}
