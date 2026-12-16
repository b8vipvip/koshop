import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('MariaDB benchmark uses the actual Live Helper Chat installer lh_msg schema', () => {
  const source = readFileSync(new URL('../../../scripts/benchmark-chat-unread.php', import.meta.url), 'utf8')
  assert.match(source, /KEY chat_id_id \(chat_id, id\)/)
  assert.match(source, /KEY user_id \(user_id\)/)
  assert.match(source, /msg LONGTEXT NOT NULL/)
  assert.match(source, /meta_msg LONGTEXT NOT NULL/)
  assert.doesNotMatch(source, /idx_chat_user_id|chat_id, user_id, id/)
  assert.match(source, /EXPLAIN ' \. \$query/)
})
