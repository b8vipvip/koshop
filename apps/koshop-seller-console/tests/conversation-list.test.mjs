import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { canLoadMoreConversations, isConversationScanLimited, mergeConversationItems } from '../src/utils/conversation-list.mjs'

test('poll refresh merges conversations without duplicates and keeps pinned rows first', () => {
  const merged = mergeConversationItems(
    [{ id: 1, lastMessageTime: 100, isPinned: false }, { id: 2, lastMessageTime: 200, isPinned: false }],
    [{ id: 1, lastMessageTime: 300, isPinned: true }, { id: 3, lastMessageTime: 250, isPinned: false }]
  )
  assert.deepEqual(merged.map(item => item.id), [1, 3, 2])
  assert.equal(merged.length, 3)
  assert.equal(merged[0].lastMessageTime, 300)
})

test('load more continues expanding a bounded sparse filter scan', () => {
  assert.equal(canLoadMoreConversations({ availableTotal: 18, displayLimit: 100, truncated: true, candidateLimit: 100 }), true)
  assert.equal(canLoadMoreConversations({ availableTotal: 140, displayLimit: 100, truncated: false, candidateLimit: 500 }), true)
  assert.equal(canLoadMoreConversations({ availableTotal: 80, displayLimit: 100, truncated: false, candidateLimit: 500 }), false)
})

test('a scan-limit notice appears only after the 500-candidate ceiling is reached', () => {
  assert.equal(isConversationScanLimited({ availableTotal: 40, displayLimit: 100, truncated: true, candidateLimit: 500 }), true)
  assert.equal(isConversationScanLimited({ availableTotal: 40, displayLimit: 100, truncated: true, candidateLimit: 300 }), false)
  assert.equal(isConversationScanLimited({ availableTotal: 140, displayLimit: 100, truncated: true, candidateLimit: 500 }), false)
})

test('inbox requests are cancelled or invalidated on filter changes and unmount', () => {
  const page = readFileSync(new URL('../src/pages/MessagesPage.vue', import.meta.url), 'utf8')
  assert.ok(page.includes('active?.abort()'))
  assert.ok(page.includes('controller.signal.aborted || active !== controller'))
  assert.ok(page.includes('for (const controller of flagControllers) controller.abort()'))
  assert.ok(page.includes('onBeforeUnmount(() =>'))
  assert.ok(page.includes("query.set('poll', '1')"))
  assert.ok(page.includes('@click="loadMore"'))
})

test('same-second activity uses the latest message ID before the conversation ID', () => {
  const merged = mergeConversationItems(
    [
      { id: 1, lastMessageTime: 100, lastMessageId: 10 },
      { id: 2, lastMessageTime: 100, lastMessageId: 20 },
      { id: 4, lastMessageTime: 100, lastMessageId: 0 },
      { id: 5, lastMessageTime: 100, lastMessageId: 0 },
    ],
    [{ id: 1, lastMessageTime: 100, lastMessageId: 30 }],
  )
  assert.deepEqual(merged.map(item => item.id), [1, 2, 5, 4])
})
