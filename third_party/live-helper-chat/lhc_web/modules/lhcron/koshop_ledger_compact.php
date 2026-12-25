<?php
/**
 * Explicit operator-run maintenance. Default dry-run; never auto-schedule.
 * php cron.php -s site_admin -c cron/koshop_ledger_compact
 */
require_once dirname(__DIR__).'/lhkoshopchat/ledger-receipt-compaction.php';
$apply=getenv('KOSHOP_LEDGER_COMPACT_APPLY');
if($apply!==false&&!in_array($apply,['0','1'],true))throw new InvalidArgumentException('Invalid ledger compaction mode');
$after=getenv('KOSHOP_LEDGER_COMPACT_AFTER_ID');
$limit=getenv('KOSHOP_LEDGER_COMPACT_LIMIT');
$limit=$limit===false?100:koshopLedgerCompactInteger($limit);
if($limit===null||(int)$limit>100)throw new InvalidArgumentException('Invalid ledger compaction limit');
$result=koshopCompactChatLedgerReceipts(ezcDbInstance::get(),time(),$after===false?'0':$after,(int)$limit,$apply==='1');
echo json_encode($result,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES).PHP_EOL;
