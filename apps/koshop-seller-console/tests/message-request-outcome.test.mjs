import assert from 'node:assert/strict'
import test from 'node:test'
import { clearIdempotencyKey, clearIdempotencyKeyByRequestId, getOrCreateIdempotencyKey, isUncertainMessageRequest, listPendingIdempotencyKeys, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'

test('timeouts, upstream 5xx, network failures, and malformed success bodies are uncertain', () => {
  assert.equal(isUncertainMessageRequest({ timedOut: true, errorName: 'AbortError' }), true)
  assert.equal(isUncertainMessageRequest({ status: 504 }), true)
  assert.equal(isUncertainMessageRequest({ status: 500 }), true)
  assert.equal(isUncertainMessageRequest({ errorName: 'TypeError' }), true)
  assert.equal(isUncertainMessageRequest({ status: 200, responseParsed: false }), true)
})

test('definitive 4xx failures and route-change aborts are not marked uncertain', () => {
  assert.equal(isUncertainMessageRequest({ status: 400, errorName: 'Error' }), false)
  assert.equal(isUncertainMessageRequest({ status: 422, errorName: 'Error' }), false)
  assert.equal(isUncertainMessageRequest({ errorName: 'AbortError' }), false)
  assert.equal(isUncertainMessageRequest({ status: 200, responseParsed: true }), false)
})

test('uncertain outcomes tell the seller to inspect the current conversation before retrying', () => {
  assert.match(uncertainMessageRequestText('发送'), /先刷新并检查当前会话消息记录/)
  assert.match(uncertainMessageRequestText('卡片发送'), /如果已出现，请勿重发/)
  assert.match(uncertainMessageRequestText('图片上传'), /确认未出现后再重试/)
})

class MemoryStorage {
  values = new Map()
  get length() { return this.values.size }
  key(index) { return Array.from(this.values.keys())[index] ?? null }
  getItem(key) { return this.values.get(key) ?? null }
  setItem(key, value) { this.values.set(key, value) }
  removeItem(key) { this.values.delete(key) }
}

test('idempotency keys survive uncertain retries, differ by payload, and clear only after a definitive result', () => {
  const storage = new MemoryStorage()
  let sequence = 0
  const makeId = () => `request-id-${String(++sequence).padStart(4, '0')}`
  const payload = { content: '同一条回复' }
  const first = getOrCreateIdempotencyKey('chat-1', 'text', payload, storage, 1000, makeId)
  const retry = getOrCreateIdempotencyKey('chat-1', 'text', { content: '同一条回复' }, storage, 2000, makeId)
  assert.equal(retry, first)

  const otherPayload = getOrCreateIdempotencyKey('chat-1', 'text', { content: '另一条回复' }, storage, 2000, makeId)
  assert.notEqual(otherPayload, first)

  assert.equal(clearIdempotencyKey('chat-1', 'text', payload, 'wrong-request-id', storage), false)
  assert.equal(clearIdempotencyKey('chat-1', 'text', payload, first, storage), true)
  const afterSuccess = getOrCreateIdempotencyKey('chat-1', 'text', payload, storage, 3000, makeId)
  assert.notEqual(afterSuccess, first)
})

test('idempotency records survive the server ledger retention window and then expire; object key order is canonical', () => {
  const storage = new MemoryStorage()
  let sequence = 0
  const makeId = () => `expired-id-${++sequence}`
  const first = getOrCreateIdempotencyKey('chat-2', 'card', { b: 2, a: 1 }, storage, 1000, makeId)
  const same = getOrCreateIdempotencyKey('chat-2', 'card', { a: 1, b: 2 }, storage, 2000, makeId)
  assert.equal(same, first)
  const beforeServerExpiry = getOrCreateIdempotencyKey('chat-2', 'card', { a: 1, b: 2 }, storage, 1000 + 29 * 24 * 60 * 60 * 1000, makeId)
  assert.equal(beforeServerExpiry, first)
  const expired = getOrCreateIdempotencyKey('chat-2', 'card', { a: 1, b: 2 }, storage, 1000 + 30 * 24 * 60 * 60 * 1000 + 1, makeId)
  assert.notEqual(expired, first)
})


test('pending idempotency keys survive a fresh module context via persistent localStorage', async () => {
  const persistent = new MemoryStorage()
  const previousWindow = globalThis.window
  globalThis.window = {
    localStorage: persistent,
    sessionStorage: new MemoryStorage(),
  }
  try {
    const firstModule = await import('../src/utils/message-request-outcome.mjs?persistent-first')
    const secondModule = await import('../src/utils/message-request-outcome.mjs?persistent-second')
    const payload = { content: '重启后继续确认的消息' }
    const first = firstModule.getOrCreateIdempotencyKey('chat-persist', 'text', payload, undefined, 1000, () => 'persistent-request-id-0001')
    const afterReload = secondModule.getOrCreateIdempotencyKey('chat-persist', 'text', payload, undefined, 2000, () => 'persistent-request-id-0002')
    assert.equal(afterReload, first)
    assert.equal(persistent.values.size, 1)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('pending send IDs can be listed after route changes and cleared by committed status', () => {
  const storage = new MemoryStorage()
  const first = getOrCreateIdempotencyKey('chat-status', 'text', { content: '已发送但响应丢失' }, storage, 1000, () => 'status-request-id-0001')
  const second = getOrCreateIdempotencyKey('chat-status', 'card', { productId: 'p-1' }, storage, 1000, () => 'status-request-id-0002')
  const pending = listPendingIdempotencyKeys('chat-status', storage, 2000)
  assert.deepEqual(pending.map(item => [item.action, item.requestId]).sort(), [['card', second], ['text', first]])
  assert.equal(clearIdempotencyKeyByRequestId('chat-status', 'text', first, storage), true)
  assert.deepEqual(listPendingIdempotencyKeys('chat-status', storage, 2000).map(item => item.requestId), [second])
})

test('a confirmed send in another tab cannot resurrect a cached request ID', async () => {
  const storage = new MemoryStorage()
  const a = await import('../src/utils/message-request-outcome.mjs?tab-confirm-a')
  const b = await import('../src/utils/message-request-outcome.mjs?tab-confirm-b')
  const payload = { content: '可以故意发送两次的消息' }
  const first = a.getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 1000, () => 'tab-first')
  assert.equal(b.getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 2000, () => 'tab-other'), first)
  assert.equal(b.clearIdempotencyKey('chat-tabs', 'text', payload, first, storage), true)
  assert.deepEqual(a.listPendingIdempotencyKeys('chat-tabs', storage, 3000), [])
  const next = a.getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 3000, () => 'tab-next')
  assert.equal(next, 'tab-next')
  assert.equal(b.getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 4000, () => 'tab-unexpected'), next)
})

test('a stale request-status lookup in another tab must not claim or remove an already confirmed request', async () => {
  const storage = new MemoryStorage()
  const a = await import('../src/utils/message-request-outcome.mjs?tab-status-a')
  const b = await import('../src/utils/message-request-outcome.mjs?tab-status-b')
  const payload = { content: '已经确认的旧消息' }
  const first = a.getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 1000, () => 'status-old')
  b.getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 2000, () => 'unexpected')
  assert.equal(b.clearIdempotencyKeyByRequestId('chat-stale-tab', 'text', first, storage), true)
  assert.equal(a.clearIdempotencyKeyByRequestId('chat-stale-tab', 'text', first, storage), false)
  const next = b.getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 3000, () => 'status-new')
  assert.equal(a.clearIdempotencyKey('chat-stale-tab', 'text', payload, first, storage), false)
  assert.equal(a.getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 4000, () => 'unexpected'), next)
})

test('failed localStorage writes retain the new in-memory request key for retries', async () => {
  const mod = await import('../src/utils/message-request-outcome.mjs?quota-fallback')
  const storage = new MemoryStorage()
  const payload = { content: '存储空间不足' }
  const old = mod.getOrCreateIdempotencyKey('chat-quota', 'text', payload, storage, 1000, () => 'quota-old')
  storage.setItem = () => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
  const now = 1000 + 31 * 24 * 60 * 60 * 1000
  const current = mod.getOrCreateIdempotencyKey('chat-quota', 'text', payload, storage, now, () => 'quota-current')
  assert.notEqual(current, old)
  assert.equal(mod.getOrCreateIdempotencyKey('chat-quota', 'text', payload, storage, now + 1, () => 'unexpected'), current)
  assert.deepEqual(mod.listPendingIdempotencyKeys('chat-quota', storage, now + 1).map(item => item.requestId), [current])
  assert.equal(mod.clearIdempotencyKeyByRequestId('chat-quota', 'text', current, storage), true)
  assert.deepEqual(mod.listPendingIdempotencyKeys('chat-quota', storage, now + 2), [])
})


test('idempotency key creation fails closed when storage is unavailable', () => {
  const payload = { content: 'do not send without durable key' }
  assert.throws(
    () => getOrCreateIdempotencyKey('chat-storage-off', 'text', payload, null, 1000, () => 'memory-only-id'),
    error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
})

test('quota failure does not issue a memory-only key that could be lost on reload', () => {
  const storage = new MemoryStorage()
  storage.setItem = () => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
  assert.throws(
    () => getOrCreateIdempotencyKey('chat-storage-quota', 'text', { content: 'must not be sent' }, storage, 1000, () => 'not-durable-id'),
    error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
})
