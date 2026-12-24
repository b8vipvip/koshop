<?php
require_once __DIR__.'/verify-lhc-upload-parity.php';
function expect($condition,$message) { if (!$condition) throw new RuntimeException($message); }
$sample="10 1 8:1 / / rw - ext4 /dev/test rw\n11 10 0:42 /data /var/media\\040uploads rw - tmpfs tmpfs rw\n";
expect(koshopFindUploadMount('/var/media uploads/test',$sample)===array('0:42','/data','/var/media uploads','tmpfs','tmpfs'),'deepest escaped mount');
expect(koshopFindUploadMount('/var/media uploads2',$sample)===array('8:1','/','/','ext4','/dev/test'),'prefix boundary');
expect(koshopFindUploadMount('/var/media uploads/test',$sample."12 10 0:43 / /var/media\\040uploads rw - tmpfs tmpfs rw\n")===null,'ambiguous stacked mounts');
expect(koshopFindUploadMount('/unknown','invalid')===null,'malformed mountinfo');
$root=__DIR__.'/.koshop-upload-parity-'.bin2hex(random_bytes(12));
mkdir($root,0700);mkdir($root.'/a',0700);mkdir($root.'/b',0700);symlink($root.'/a',$root.'/alias');
$key=random_bytes(32);
$original=getenv('KOSHOP_UPLOAD_DIR');
try {
    putenv('KOSHOP_UPLOAD_DIR');
    $missing=koshopVerifyLhcUploadParity($key);
    expect(!$missing['passed']&&$missing['uploadComparisonFingerprint']===null,'missing directory fails closed');
    putenv('KOSHOP_UPLOAD_DIR='.$root.'/a');
    $a=koshopVerifyLhcUploadParity($key);
    expect($a['passed']&&is_string($a['uploadComparisonFingerprint']),'actual Linux directory and mount metadata available');
    expect(!str_contains(json_encode($a),$root),'private path not emitted');
    expect(koshopVerifyLhcUploadParity('short')['uploadComparisonFingerprint']===null,'weak comparison key rejected');
    putenv('KOSHOP_UPLOAD_DIR='.$root.'/alias');
    $alias=koshopVerifyLhcUploadParity($key);
    expect($alias['passed']&&$alias['uploadComparisonFingerprint']===$a['uploadComparisonFingerprint'],'same canonical directory and mount');
    putenv('KOSHOP_UPLOAD_DIR='.$root.'/b');
    $b=koshopVerifyLhcUploadParity($key);
    expect($b['passed']&&$b['uploadComparisonFingerprint']!==$a['uploadComparisonFingerprint'],'different directory identity');
    expect(koshopVerifyLhcUploadParity(random_bytes(32))['uploadComparisonFingerprint']!==$b['uploadComparisonFingerprint'],'private key changes fingerprint');
    putenv('KOSHOP_UPLOAD_DIR='.$root.'/missing');
    expect(!koshopVerifyLhcUploadParity($key)['passed'],'unavailable directory fails closed');
} finally {
    if ($original===false) putenv('KOSHOP_UPLOAD_DIR'); else putenv('KOSHOP_UPLOAD_DIR='.$original);
    unlink($root.'/alias');rmdir($root.'/a');rmdir($root.'/b');rmdir($root);
}
echo "PASS actual Linux upload directory identity and redacted mount comparison fixtures.\n";
