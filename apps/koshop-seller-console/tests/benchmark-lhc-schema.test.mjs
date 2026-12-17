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
  assert.match(updater, /const DB_VERSION = 355;/)
  assert.match(updater, /Koshop unread-count optimization must be applied even when the admin/)
  assert.match(updater, /ADD INDEX `chat_user_id_id`/)
  assert.match(updater, /alreadyScheduled/)
})

test('seller message idempotency table is created on fresh install and DB_VERSION 355 updates', () => {
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')
  const api = read('third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php')

  assert.match(installer, /CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency`/)
  assert.ok(installer.includes('UNIQUE KEY `chat_action_request` (`chat_id`, `action`, `request_id`)'))
  assert.match(updater, /const DB_VERSION = 355;/)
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

  assert.match(seed, /if \(\$mode === 'mix-cursors'\)/)
  assert.match(seed, /koshop_seller_read_message_id/)
  assert.match(seed, /koshop_seller_read_at/)
  assert.match(seed, /JSON_VALID/)
  assert.match(seed, /STRAIGHT_JOIN lh_msg AS m FORCE INDEX \(chat_user_id_id\)/)
  assert.match(seed, /if \(\$mode === 'single-worker'\)/)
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

  assert.match(seed, /CREATE TABLE lh_koshop_unread_cache/)
  assert.match(seed, /GET_LOCK\(/)
  assert.match(seed, /cached-single-worker/)
  assert.ok(seed.includes("if ($mode === 'reset-cache')"))
  assert.match(seed, /refresh_count = refresh_count \+ 1/)
  assert.match(runner, /process\.argv\.includes\('--cached'\)/)
  assert.match(runner, /exactly one shared unread cache refresh/)
  assert.match(workflow, /Single-flight cached unread aggregation - 100k chats/)
})
