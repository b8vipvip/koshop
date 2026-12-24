<?php
/** Private operator-only synthetic filesystem probe. Never expose as an HTTP endpoint. */
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';

function koshopVerifyLhcUploadDurability($runProbe = false)
{
    $checks = array(
        'explicit_probe' => $runProbe === true,
        'explicit_directory' => false,
        'exclusive_probe_create' => false,
        'file_sync' => false,
        'linux_directory_sync' => false,
        'exact_readback' => false,
        'probe_removed' => false,
        'cleanup_directory_sync' => false,
    );
    $directory = null;
    $path = null;
    $handle = null;
    $owned = null;
    $created = false;
    if ($runProbe === true) {
        try {
            $directory = koshopResolveConfiguredMediaUploadDirectory();
            $checks['explicit_directory'] = true;
            // Never use an existing customer filename or search the directory.
            $path = $directory . DIRECTORY_SEPARATOR . '.koshop-durability-probe-' . bin2hex(random_bytes(20));
            $handle = @fopen($path,'x+b');
            if ($handle === false) throw new RuntimeException('Probe create failed');
            $created = true;
            $owned = fstat($handle);
            if (!is_array($owned) || ($owned['mode'] & 0170000) !== 0100000)
                throw new RuntimeException('Probe identity unavailable');
            $checks['exclusive_probe_create'] = true;
            $payload = "KoShop private synthetic durability probe\n";
            if (fwrite($handle,$payload) !== strlen($payload) || !fflush($handle) || !@fsync($handle))
                throw new RuntimeException('Probe file sync failed');
            $checks['file_sync'] = true;
            // The production Linux helper is shared with actual media writes.
            if (PHP_OS_FAMILY !== 'Windows') {
                koshopSyncMediaDirectory($directory,'Probe directory sync failed');
                $checks['linux_directory_sync'] = true;
            }
            clearstatcache(true,$path);
            $current = @lstat($path);
            if (is_array($current) && ($current['mode'] & 0170000) === 0100000
                && $current['dev'] === $owned['dev'] && $current['ino'] === $owned['ino']) {
                // Read only the original exclusive descriptor. A pathname
                // can change between lstat and open; never reopen it.
                $checks['exact_readback'] = rewind($handle) && fread($handle,strlen($payload)+1) === $payload;
            }
            if (!fclose($handle)) {
                $checks['file_sync'] = false;
                throw new RuntimeException('Probe close failed');
            }
            $handle = null;
        } catch (Throwable $e) {
            // Fail closed; emit check names only, never the path or raw error.
        } finally {
            if (is_resource($handle)) @fclose($handle);
            if ($created && is_array($owned) && is_string($path)) {
                clearstatcache(true,$path);
                $current = @lstat($path);
                // Never delete a replaced path or an unverified file.
                if (is_array($current) && ($current['mode'] & 0170000) === 0100000
                    && $current['dev'] === $owned['dev'] && $current['ino'] === $owned['ino']
                    && @unlink($path)) {
                    $checks['probe_removed'] = true;
                    try {
                        if (PHP_OS_FAMILY !== 'Windows') {
                            koshopSyncMediaDirectory($directory,'Probe cleanup directory sync failed');
                            $checks['cleanup_directory_sync'] = true;
                        }
                    } catch (Throwable $e) {}
                }
            }
        }
    }
    return array('schema'=>'koshop-lhc-upload-durability-v1','sapi'=>PHP_SAPI,
        'passed'=>!in_array(false,$checks,true),'checks'=>$checks,
        'limitations'=>array('Authorized synthetic create/sync/read/remove only, not customer media.',
            'A pass does not demonstrate power-loss survival, database commit ordering, mount parity, backup or production acceptance.',
            'If cleanup is false, privately inspect the probe prefix before proceeding; do not bulk-delete files.'));
}

if (PHP_SAPI==='cli'&&isset($_SERVER['SCRIPT_FILENAME'])&&realpath($_SERVER['SCRIPT_FILENAME'])===__FILE__) {
    fwrite(STDERR,"Include this helper privately and explicitly authorize the synthetic probe. See docs/deploy/LHC_SCHEMA_ACCEPTANCE.md.\n");
    exit(2);
}
