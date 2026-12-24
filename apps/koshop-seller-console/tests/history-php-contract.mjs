// Run with the real PHP history-conversations fixture piped to stdin
// under the required PHP regression matrix. All records are synthetic.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateHistoryPage } from '../src/utils/history-list.mjs'

const marker = 'KOSHOP_HISTORY_CONTRACT='
const lines = readFileSync(0, 'utf8').split('\n').filter(line => line.startsWith(marker))
assert.equal(lines.length, 1, 'PHP must emit one route contract fixture bundle')
const cases = JSON.parse(lines[0].slice(marker.length))
assert.deepEqual(cases.map(row => row.name), [
  'first','second','third','closed','search','restrictedNext','budget',
  'resumed','stale','recovered','legacyInitial','preview','emptyTerminal',
])
for (const {name,beforeId,status,data} of cases) {
  assert.equal(status, 200, name+' must be a successful PHP route result')
  const verified = validateHistoryPage(data,beforeId)
  assert.ok(verified, name+' actual PHP metadata rejected by seller renderer')
  assert.deepEqual(verified.items,data.items,name+' must preserve all authorized rows')
  assert.equal(verified.nextBeforeId,data.pagination.nextBeforeId)
  assert.equal(verified.hasMore,data.pagination.hasMore)
  assert.equal(verified.truncated,data.pagination.truncated)
}
const terminal = cases.find(row=>row.name==='third')
const badTerminal = structuredClone(terminal.data)
badTerminal.pagination.nextBeforeId = terminal.beforeId
assert.equal(validateHistoryPage(badTerminal,terminal.beforeId),null,'Malformed terminal cannot hide unseen conversations')
const sparse = cases.find(row=>row.name==='stale')
assert.equal(sparse.data.pagination.scanned,500)
assert.equal(sparse.data.items.length,0)
assert.equal(sparse.data.pagination.hasMore,true)
assert.equal(sparse.data.pagination.truncated,true)
const falseExhaustion = structuredClone(sparse.data)
falseExhaustion.pagination.hasMore=false
falseExhaustion.pagination.truncated=false
assert.equal(validateHistoryPage(falseExhaustion,sparse.beforeId),null,'A full raw scan budget cannot claim true exhaustion')
console.log('PASS actual PHP history route -> JS validator: '+cases.length+' synthetic scenarios and malformed terminal checks.')
