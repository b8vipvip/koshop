import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeHistoryConversations } from '../src/utils/history-list.mjs'

test('read-only history pages merge by conversation ID without duplicates', () => {
  const first = [{ id: 131, buyerName: 'newest' }, { id: 82, buyerName: 'middle' }]
  const merged = mergeHistoryConversations(first, [
    { id: 82, buyerName: 'updated' },
    { id: 81, buyerName: 'older' },
    { id: 1, buyerName: 'oldest' },
  ])
  assert.deepEqual(merged.map(item => item.id), [131, 82, 81, 1])
  assert.equal(merged.find(item => item.id === 82).buyerName, 'updated')
})

test('history merge ignores records without stable conversation IDs', () => {
  assert.deepEqual(mergeHistoryConversations([{ buyerName: 'bad' }], [{ id: 2 }]).map(item => item.id), [2])
})
