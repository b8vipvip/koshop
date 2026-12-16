import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')

test('MariaDB benchmark uses the LHC installer schema plus the managed unread index', () => {
  const source = read('scripts/benchmark-chat-unread.php')
  assert.match(source, /KEY chat_id_id \(chat_id, id\)/)
  assert.match(source, /KEY user_id \(user_id\)/)
  assert.match(source, /KEY chat_user_id_id \(chat_id, user_id, id\)/)
  assert.match(source, /msg LONGTEXT NOT NULL/)
  assert.match(source, /meta_msg LONGTEXT NOT NULL/)
  assert.doesNotMatch(source, /idx_chat_user_id/)
  assert.match(source, /EXPLAIN ' \. \$query/)
})

test('LHC fresh install and automatic schema updater both create the unread composite index', () => {
  const installer = read('third_party/live-helper-chat/lhc_web/cli/lib/install.php')
  const structure = JSON.parse(read('third_party/live-helper-chat/lhc_web/doc/update_db/structure.json'))
  const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php')
  const messageTable = installer.slice(installer.indexOf('// Chat messages'), installer.indexOf('// Forgot password table'))
  assert.match(messageTable, /chat_user_id_id/)
  assert.match(messageTable, /chat_id/)
  assert.match(messageTable, /user_id/)
  assert.equal(
    structure.tables_indexes.lh_msg.new.chat_user_id_id,
    'ALTER TABLE `lh_msg` ADD INDEX `chat_user_id_id` (`chat_id`, `user_id`, `id`);'
  )
  assert.match(updater, /const DB_VERSION = 354;/)
  assert.match(updater, /Koshop unread-count optimization must be applied even when the admin/)
  assert.match(updater, /ADD INDEX \`chat_user_id_id\`/)
  assert.match(updater, /alreadyScheduled/)
})
