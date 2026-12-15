import assert from 'node:assert/strict'
import test from 'node:test'
import { latestMessageId, mergeMessages } from '../src/utils/message-history.mjs'

test('merges older and newer pages by stable ID without duplicates', () => {
  const existing = [{ id: 101, content: '101' }, { id: 103, content: 'old 103' }]
  const incoming = [{ id: 100, content: '100' }, { id: 103, content: 'updated 103' }, { id: 104, content: '104' }]
  assert.deepEqual(mergeMessages(existing, incoming), [
    { id: 100, content: '100' },
    { id: 101, content: '101' },
    { id: 103, content: 'updated 103' },
    { id: 104, content: '104' },
  ])
})

test('finds the highest numeric message cursor independent of order', () => {
  assert.equal(latestMessageId([{ id: 99 }, { id: '103' }, { id: 101 }]), 103)
  assert.equal(latestMessageId([]), 0)
})
