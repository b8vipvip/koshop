import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('read-only history route does not mark read or poll', () => {
  const router = readFileSync(new URL('../src/router.ts', import.meta.url), 'utf8')
  const detail = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  assert.ok(router.includes('/history'))
  assert.ok(detail.includes("readOnly ? '返回接待' : '查看历史'"))
  // Read acknowledgement now goes through the rendered-tail gate. Keep
  // checking readonly at that entry point instead of the obsolete load path.
  const tailSource = detail.slice(detail.indexOf('function readPresentedTail()'), detail.indexOf('async function presentTail('))
  const invoke = new Function('document', 'readOnly', 'messageStream', 'read', tailSource + ';readPresentedTail()')
  invoke({ hidden: false }, { value: true }, { get value() { throw new Error('readonly reached the message DOM') } }, () => { throw new Error('readonly marked a message read') })
  assert.ok(detail.includes('readOnly.value || !id'))
  assert.ok(detail.includes('!document.hidden && !readOnly.value'))
  // The composer requires both current conversation read and verified seller identity.
  assert.ok(detail.includes('v-if="composerAvailable"'))
  assert.ok(detail.includes('const composerAvailable=computed(()=>draftConversationAuthorized.value&&draftAvailable.value)'))
  assert.match(detail,/const draftConversationAuthorized=computed\(\(\)=>[^\n]+!readOnly.value&&isSellerPageCurrent\(\)\)/)
})

