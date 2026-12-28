import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')

test('unread benchmark compares old, composite and automatic plans on one lh_msg table', () => {
  const source = read('scripts/benchmark-chat-unread.php')
  assert.match(source, /CREATE TABLE lh_msg/)
  assert.match(source, /FORCE INDEX \(chat_id_id\)/)
  assert.match(source, /FORCE INDEX \(chat_user_id_id\)/)
  assert.match(source, /'automatic' => 'lh_msg'/)
  assert.match(source, /warmupIterations = 3/)
  assert.match(source, /\$iteration % count\(\$variantNames\)/)
  assert.match(source, /KEY chat_id_id \(chat_id, id\)/)
  assert.match(source, /ADD INDEX chat_user_id_id \(chat_id, user_id, id\)/)
  assert.match(source, /EXPLAIN ' \. \$query/)
})

test('LHC fresh install and automatic schema updater both create the unread composite index', () => {
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const messageTable = installer.slice(installer.indexOf('// Chat messages'), installer.indexOf('// Forgot password table'))
  const structure = JSON.parse(read('third_party/live-helper-chat/lhc_web/doc/update_db/structure.json'))
  const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')
  assert.match(messageTable, /chat_user_id_id/)
  assert.match(messageTable, /chat_id/)
  assert.match(messageTable, /user_id/)
  assert.equal(
    structure.tables_indexes.lh_msg.new.chat_user_id_id,
    'ALTER TABLE `lh_msg` ADD INDEX `chat_user_id_id` (`chat_id`, `user_id`, `id`);'
  )
  assert.match(updater, /const DB_VERSION = 359;/)
  assert.match(updater, /Koshop unread-count optimization must be applied even when the admin/)
  assert.match(updater, /ADD INDEX `chat_user_id_id`/)
  assert.match(updater, /alreadyScheduled/)
})

test('seller message idempotency table is created on fresh install and DB_VERSION 356 updates', () => {
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')
  const api = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php')

  assert.match(installer, /CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency`/)
  assert.ok(installer.includes('UNIQUE KEY `chat_action_request` (`chat_id`, `action`, `request_id`)'))
  assert.match(updater, /const DB_VERSION = 359;/)
  assert.match(updater, /SHOW TABLES LIKE 'lh_koshop_message_idempotency'/)
  assert.ok(updater.includes('lh_koshop_message_idempotency'))
  assert.match(api, /INSERT IGNORE INTO lh_koshop_message_idempotency/)
  assert.match(api, /FOR UPDATE/)
  assert.match(api, /koshopExecuteIdempotentSellerReply/)
})

test('full unread benchmark compares a single SQL query using the actual LHC chat schema', () => {
  const seed = read('scripts/benchmark-chat-unread.php')
  const runner = read('scripts/run-chat-unread-full-benchmark.mjs')
  const workflow = read('.github/workflows/lhc-unread-benchmark.yml')
  const helper = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php')

  assert.match(seed, /if \(\$mode === 'mix-cursors'\)/)
  assert.match(seed, /koshop_seller_read_message_id/)
  assert.match(seed, /koshop_seller_read_at/)
  assert.match(helper, /JSON_VALID/)
  assert.match(helper, /koshopJsonIntegerExpression/)
  assert.match(helper, /STRAIGHT_JOIN lh_msg AS m FORCE INDEX \(chat_user_id_id\)/)
  assert.match(seed, /if \(\$mode === 'single-worker'\)/)
  assert.match(seed, /if \(\$mode === 'verify-cache'\)/)
  assert.match(runner, /process\.argv\.includes\('--single'\)/)
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const chatStart = installer.indexOf('CREATE TABLE IF NOT EXISTS `lh_chat`')
  const chatEnd = installer.indexOf('CREATE TABLE `lh_chat_blocked_user`', chatStart)
  const chatSchema = installer.slice(chatStart, chatEnd)
  assert.doesNotMatch(chatSchema, /`identifier`/)
  assert.doesNotMatch(seed, /identifier/)
  assert.match(workflow, /Single-query unread aggregation - 10k\/50k\/100k chats/)
})

test('single-flight unread cache benchmark serializes concurrent refreshes', () => {
  const seed = read('scripts/benchmark-chat-unread.php')
  const runner = read('scripts/run-chat-unread-full-benchmark.mjs')
  const workflow = read('.github/workflows/lhc-unread-benchmark.yml')
  const helper = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php')

  assert.match(seed, /productionUnreadCacheSchema/)
  assert.match(helper, /GET_LOCK\(/)
  assert.match(seed, /cached-single-worker/)
  assert.ok(seed.includes("if ($mode === 'reset-cache')"))
  assert.match(helper, /refresh_count = refresh_count \+ 1/)
  assert.match(runner, /process\.argv\.includes\('--cached'\)/)
  assert.match(runner, /exactly one shared unread cache refresh/)
  assert.match(workflow, /Single-flight cached unread aggregation - 100k chats/)
  assert.match(workflow, /Verify production cache invalidation, TTL, lock fallback and missing-schema fallback/)
})


test('production unread cache schema is installed and upgraded at DB_VERSION 356', () => {
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')
  const api = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php')
  const helper = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php')
  const seed = read('scripts/benchmark-chat-unread.php')
  const installerDdl = installer.match(/CREATE TABLE IF NOT EXISTS `lh_koshop_unread_cache`[\s\S]*?;/)?.[0]
  const updaterDdl = updater.match(/"CREATE TABLE IF NOT EXISTS `lh_koshop_unread_cache`[\s\S]*?;"/)?.[0]?.slice(1, -1)
  const installerSeed = installer.match(/INSERT IGNORE INTO `lh_koshop_unread_cache` \(`id`\) VALUES \(1\);/)?.[0]
  const updaterSeed = updater.match(/"INSERT IGNORE INTO `lh_koshop_unread_cache` \(`id`\) VALUES \(1\);"/)?.[0]?.slice(1, -1)
  const normalize = value => value?.replace(/\s+/g, ' ').trim()
  assert.ok(installerDdl && updaterDdl)
  assert.equal(normalize(installerDdl), normalize(updaterDdl))
  assert.ok(installerSeed && updaterSeed)
  assert.equal(normalize(installerSeed), normalize(updaterSeed))
  assert.match(seed, /productionUnreadCacheSchema/)
  assert.match(installer, /CREATE TABLE IF NOT EXISTS `lh_koshop_unread_cache`/)
  assert.match(installer, /generation/)
  assert.match(updater, /SHOW TABLES LIKE 'lh_koshop_unread_cache'/)
  assert.match(updater, /const DB_VERSION = 359;/)
  assert.match(updater, /INSERT IGNORE INTO `lh_koshop_unread_cache`/)
  assert.match(api, /koshopGetCachedUnreadTotal/)
  assert.match(api, /koshopInvalidateUnreadTotalCache/)
  assert.match(api, /database update to DB_VERSION 356/)
  assert.doesNotMatch(api, /database update to DB_VERSION 355/)
  assert.match(helper, /GET_LOCK/)
  assert.match(helper, /RELEASE_LOCK/)
  assert.match(helper, /generation = \?/)
})


test('seller send idempotency wraps the real LHC ORM on the same ezcDbInstance PDO', () => {
  const api = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php')
  const chat = read('third_party/live-helper-chat/lhc_web/lib/core/lhchat/lhchat.php')
  const trait = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhdbtrait.php')
  const sendCalls = api.match(/koshopExecuteIdempotentSellerReply\(\$id, '(?:media|card|text)'/g) || []

  // LHC's persistent session is created from the exact PDO returned by
  // ezcDbInstance::get(), which is also the connection opened by the ledger.
  assert.match(chat, /new ezcPersistentSession\(\s*ezcDbInstance::get\(\)/)
  assert.match(trait, /self::getSession\(\)->saveOrUpdate\(\$this/)
  const sellerTxn=api.slice(api.indexOf('function koshopExecuteIdempotentSellerReply('),api.indexOf('function koshopUnreadCounts('))
  assert.match(sellerTxn, /\$db = ezcDbInstance::get\(\);[\s\S]*?\$db->beginTransaction\(\) !== true \|\| !\$db->inTransaction\(\)/)
  assert.ok(sellerTxn.indexOf('if ($db->inTransaction())')<sellerTxn.indexOf('$db->beginTransaction()'),'Reject caller transactions before ledger work')
  assert.doesNotMatch(sellerTxn,/DELETE FROM lh_koshop_message_idempotency/i,'Seller send must not delete an unresolved identity based on age')
  const buyerTxn=read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php')
  assert.doesNotMatch(buyerTxn,/DELETE FROM lh_koshop_message_idempotency/i,'Buyer send must not delete aged seller or buyer identities')
  assert.equal(sendCalls.length, 3, 'text, media and card sends must all use the idempotency transaction')
  assert.match(api, /\$m->saveThis\(\);\s*koshopPersistSellerReply\(\$c, \$m, '(?:media|card|text)', true\);/)
  assert.equal((sellerTxn.match(/\$db->commit\(\) !== true/g)||[]).length,2,'New send and cached replay must each require confirmed commit')
  assert.match(sellerTxn, /\$db->inTransaction\(\) && \$db->rollBack\(\) !== true/)
})


test('seller media uploads have durable crash-recovery manifests and scheduled cleanup', () => {
  const api = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php')
  const helper = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php')
  const cron = read('third_party/live-helper-chat/lhc_web/modules/lhcron/koshop_media_uploads.php')
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')

  assert.match(updater, /const DB_VERSION = 359;/)
  assert.match(installer, /CREATE TABLE IF NOT EXISTS `lh_koshop_media_uploads`/)
  assert.match(updater, /CREATE TABLE IF NOT EXISTS `lh_koshop_media_uploads`/)
  assert.ok(api.includes("require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/media-upload-reconciliation.php'"))
  assert.match(api, /koshopRegisterMediaUpload\(\$db, \$id, \$requestId/)
  assert.match(api, /koshopMarkMediaUploadAttached\(\$db, \$uploadId\)/)
  assert.match(api, /if \(!koshopRecoverFailedMediaUpload\(\$db, \$dir, \$uploadId\)\)/)
  const recover = helper.slice(helper.indexOf('function koshopRecoverFailedMediaUpload'), helper.indexOf('function koshopCleanupStaleMediaUploads'))
  assert.match(recover, /if \(\$db->inTransaction\(\)\) return false;[\s\S]*?if \(!is_array\(\$row\)\) return false;/)
  assert.match(recover, /if \(!in_array\(\$row\['state'\]\?\?null,array\(0,'0'\),true\)\) return false;[\s\S]*?\$claim->rowCount\(\) !== 1 \|\| \$db->inTransaction\(\)[\s\S]*?koshopRemoveGuardedMediaFiles\(\$directory, \$row\)/)
  const sweep=helper.slice(helper.indexOf('function koshopCleanupStaleMediaUploads'),helper.indexOf('function koshopRemoveAttachedMediaUploadGuard'))
  assert.match(sweep,/\$claim->rowCount\(\) === 1[\s\S]*?\$claimedRows\[\] = \$row/)
  assert.match(sweep,/\$db->commit\(\) !== true \|\| \$db->inTransaction\(\)[\s\S]*?foreach \(\$claimedRows as \$row\)[\s\S]*?koshopRemoveGuardedMediaFiles/,'Only verified, durably claimed rows can reach media cleanup')
  assert.match(recover, /if \(!\$result\['safe'\]\) return false;[\s\S]*?koshopDeleteMediaUploadManifest/)
  assert.doesNotMatch(api, /if \(\$state !== 1\)[\s\S]*?koshopCleanupStoredFiles/)
  assert.match(helper, /state IN \(0, 2\)/)
  assert.match(helper, /state = 1[\s\S]*?WHERE upload_id = \? AND state = 0/)
  assert.match(helper, /koshopSafeMediaUploadFilename/)
  assert.match(cron, /koshopCleanupStaleMediaUploads/)
  assert.match(cron, /86400/)
})

test('DB359 applies the exact request-token collation to install, upgrade and release evidence',()=>{
  const installer=read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const updater=read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')
  const checker=read('scripts/verify-lhc-release-schema.php')
  const collation='\x60request_id\x60 varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL'
  assert.equal(installer.split(collation).length-1,2,'Both fresh-install token columns use exact collation')
  assert.equal(updater.split(collation).length-1,2,'Both migration-created token columns use exact collation')
  assert.ok(updater.includes('koshopRequestIdCollationMigration'))
  assert.ok(checker.includes('request_token_collation_'))
})

test('ledger receipt compaction is explicit, bounded and replaces only exact receipt bytes while retaining identity columns',()=>{
 const helper=read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/ledger-receipt-compaction.php')
 const cli=read('third_party/live-helper-chat/lhc_web/modules/lhcron/koshop_ledger_compact.php')
 const seller=read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php')
 const buyer=read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php')
 assert.match(helper,/bool \$apply = false/)
 assert.match(helper,/WHERE id > \? ORDER BY id ASC LIMIT/)
 assert.match(helper,/\$limit>100/)
 assert.match(helper,/UPDATE lh_koshop_message_idempotency SET response_json=\? WHERE id=\? AND chat_id=\?/)
 assert.match(helper,/BINARY response_json = BINARY \?/)
 assert.match(helper,/EXISTS \(SELECT 1 FROM lh_msg/)
 assert.doesNotMatch(helper,/DELETE FROM lh_koshop_message_idempotency/i)
 assert.match(cli,/\$apply==='1'/)
 for(const writer of [seller,buyer]){
  assert.match(writer,/"koshopLedgerArchived":1/)
  assert.match(writer,/status'=>'archived'/)
  assert.match(writer,/旧发送回执已归档/)
 }
})
