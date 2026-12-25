import assert from 'node:assert/strict'
import test from 'node:test'
import { bindSellerPendingRequests, clearIdempotencyKey, clearIdempotencyKeyByRequestId, getOrCreateIdempotencyKey, isUncertainMessageRequest, listPendingIdempotencyKeys, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'

test('timeouts, upstream 5xx, network failures, and malformed success bodies are uncertain', () => {
  assert.equal(isUncertainMessageRequest({ timedOut: true, errorName: 'AbortError' }), true)
  assert.equal(isUncertainMessageRequest({ status: 504 }), true)
  assert.equal(isUncertainMessageRequest({ status: 500 }), true)
  assert.equal(isUncertainMessageRequest({ status: 409 }), true)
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

test('idempotency records preserve the old identity after the retention window; object key order is canonical', () => {
  const storage = new MemoryStorage()
  let sequence = 0
  const makeId = () => `expired-id-${++sequence}`
  const first = getOrCreateIdempotencyKey('chat-2', 'card', { b: 2, a: 1 }, storage, 1000, makeId)
  const same = getOrCreateIdempotencyKey('chat-2', 'card', { a: 1, b: 2 }, storage, 2000, makeId)
  assert.equal(same, first)
  const beforeServerExpiry = getOrCreateIdempotencyKey('chat-2', 'card', { a: 1, b: 2 }, storage, 1000 + 29 * 24 * 60 * 60 * 1000, makeId)
  assert.equal(beforeServerExpiry, first)
  for(const age of [30*24*60*60*1000,30*24*60*60*1000+1]){
    assert.throws(()=>getOrCreateIdempotencyKey('chat-2','card',{a:1,b:2},storage,1000+age,makeId),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
    assert.equal(listPendingIdempotencyKeys('chat-2',storage,1000+age)[0]?.requestId,first)
  }
  assert.equal(sequence,1)
  assert.equal(clearIdempotencyKeyByRequestId('chat-2','card',first,storage),true)
  assert.notEqual(getOrCreateIdempotencyKey('chat-2','card',{a:1,b:2},storage,1000+31*24*60*60*1000,makeId),first)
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

test('identical intentional sends in separate tabs get distinct IDs while each tab retains its own retry ID', () => {
  const storage = new MemoryStorage()
  const payload = { content: '可以故意发送两次的消息' }
  const tabA = getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 1000, () => 'tab-a-request-id', 'tab-a-scope')
  const tabB = getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 1000, () => 'tab-b-request-id', 'tab-b-scope')
  assert.notEqual(tabA, tabB)
  assert.equal(getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 2000, () => 'unexpected-a', 'tab-a-scope'), tabA)
  assert.equal(getOrCreateIdempotencyKey('chat-tabs', 'text', payload, storage, 2000, () => 'unexpected-b', 'tab-b-scope'), tabB)
  assert.deepEqual(listPendingIdempotencyKeys('chat-tabs', storage, 3000, 'tab-a-scope').map(item => item.requestId), [tabA])
  assert.deepEqual(listPendingIdempotencyKeys('chat-tabs', storage, 3000, 'tab-b-scope').map(item => item.requestId), [tabB])
  assert.equal(clearIdempotencyKey('chat-tabs', 'text', payload, tabA, storage, 'tab-a-scope'), true)
  assert.equal(listPendingIdempotencyKeys('chat-tabs', storage, 4000, 'tab-b-scope')[0].requestId, tabB)
})

test('a status lookup in one tab cannot clear another tab operation with identical content', () => {
  const storage = new MemoryStorage()
  const payload = { content: '两个标签页分别发送' }
  const tabA = getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 1000, () => 'status-tab-a', 'tab-a')
  const tabB = getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 2000, () => 'status-tab-b', 'tab-b')
  assert.equal(clearIdempotencyKeyByRequestId('chat-stale-tab', 'text', tabA, storage, 'tab-b'), false)
  assert.equal(clearIdempotencyKeyByRequestId('chat-stale-tab', 'text', tabA, storage, 'tab-a'), true)
  assert.equal(getOrCreateIdempotencyKey('chat-stale-tab', 'text', payload, storage, 3000, () => 'unexpected', 'tab-b'), tabB)
})

test('browser sessionStorage scopes identical sends independently while surviving reload in each tab', async () => {
  const sharedLocal = new MemoryStorage()
  const sessionA = new MemoryStorage()
  const sessionB = new MemoryStorage()
  const previousWindow = globalThis.window
  try {
    globalThis.window = { localStorage: sharedLocal, sessionStorage: sessionA }
    const tabA = await import('../src/utils/message-request-outcome.mjs?real-tab-a')
    const payload = { content: '跨标签页的相同回复' }
    const idA = tabA.getOrCreateIdempotencyKey('chat-real-tabs', 'text', payload, undefined, 1000, () => 'real-tab-a-id')
    globalThis.window = { localStorage: sharedLocal, sessionStorage: sessionB }
    const tabB = await import('../src/utils/message-request-outcome.mjs?real-tab-b')
    const idB = tabB.getOrCreateIdempotencyKey('chat-real-tabs', 'text', payload, undefined, 1000, () => 'real-tab-b-id')
    assert.notEqual(idA, idB)
    globalThis.window = { localStorage: sharedLocal, sessionStorage: sessionA }
    const tabAReload = await import('../src/utils/message-request-outcome.mjs?real-tab-a-reload')
    assert.equal(tabAReload.getOrCreateIdempotencyKey('chat-real-tabs', 'text', payload, undefined, 2000, () => 'unexpected'), idA)
    assert.deepEqual(tabAReload.listPendingIdempotencyKeys('chat-real-tabs', undefined, 2000).map(item => item.requestId), [idA])
    globalThis.window = { localStorage: sharedLocal, sessionStorage: sessionB }
    const tabBReload = await import('../src/utils/message-request-outcome.mjs?real-tab-b-reload')
    assert.equal(tabBReload.getOrCreateIdempotencyKey('chat-real-tabs', 'text', payload, undefined, 2000, () => 'unexpected'), idB)
    assert.deepEqual(tabBReload.listPendingIdempotencyKeys('chat-real-tabs', undefined, 2000).map(item => item.requestId), [idB])
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('legacy pending request IDs migrate into a tab scope without changing the request ID', () => {
  const storage = new MemoryStorage()
  const payload = { content: '升级前尚未确认的消息' }
  // Seed a legacy key using the current canonical payload fingerprint.
  const legacy = getOrCreateIdempotencyKey('chat-legacy', 'text', payload, storage, 1000, () => 'legacy-request-id-0001', 'non-browser')
  const legacyStorageKey = [...storage.values.keys()][0]
  const legacyValue = storage.getItem(legacyStorageKey)
  storage.removeItem(legacyStorageKey)
  const legacyFormatKey = legacyStorageKey.replace(':non-browser:', ':')
  storage.setItem(legacyFormatKey, legacyValue)
  assert.equal(getOrCreateIdempotencyKey('chat-legacy', 'text', payload, storage, 2000, () => 'unexpected-new-id', 'tab-after-upgrade'), legacy)
  assert.equal(listPendingIdempotencyKeys('chat-legacy', storage, 3000, 'tab-after-upgrade')[0].requestId, legacy)
})


test('expired pending send remains durable while failed storage writes for genuinely different content fail closed', async () => {
  const mod = await import('../src/utils/message-request-outcome.mjs?quota-fallback')
  const storage = new MemoryStorage()
  const payload = { content: '存储空间不足' }
  const old = mod.getOrCreateIdempotencyKey('chat-quota', 'text', payload, storage, 1000, () => 'quota-old')
  const oldRecord = storage.getItem([...storage.values.keys()][0])
  storage.setItem = () => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
  const now = 1000 + 31 * 24 * 60 * 60 * 1000
  assert.throws(
    () => mod.getOrCreateIdempotencyKey('chat-quota','text',payload,storage,now,()=> 'quota-current'),
    error=>error.code==='IDEMPOTENCY_STATUS_REQUIRED'
  )
  assert.throws(
    () => mod.getOrCreateIdempotencyKey('chat-quota','text',{content:'genuinely different'},storage,now,()=> 'quota-current'),
    error=>error.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
  assert.equal(storage.getItem([...storage.values.keys()][0]), oldRecord)
  assert.equal(old, 'quota-old')
})

test('clock rollback never replaces a pending text/media/card key and still allows exact status reconciliation',()=>{
  const storage=new MemoryStorage()
  for(const action of ['text','media','card']){
    const payload={kind:action,content:'synthetic pending'}
    const old=getOrCreateIdempotencyKey('clock-rollback',action,payload,storage,2000,()=>`synthetic-${action}-old-request`,'fixture-tab')
    const snapshot=new Map(storage.values)
    let allocations=0
    assert.throws(()=>getOrCreateIdempotencyKey('clock-rollback',action,payload,storage,1000,()=>{allocations++;return 'unsafe-new-id'},'fixture-tab'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
    assert.equal(allocations,0)
    assert.deepEqual(storage.values,snapshot)
    assert.ok(listPendingIdempotencyKeys('clock-rollback',storage,1000,'fixture-tab').some(r=>r.requestId===old&&r.action===action))
    // Catching up the clock restores the same pending send, never a new send.
    assert.equal(getOrCreateIdempotencyKey('clock-rollback',action,payload,storage,3000,()=>{allocations++;return 'unsafe-new-id'},'fixture-tab'),old)
    assert.equal(clearIdempotencyKeyByRequestId('clock-rollback',action,old,storage,'fixture-tab'),true)
  }
})

test('clock rollback retains a legacy pending send across module reload for status only',async()=>{
  const storage=new MemoryStorage()
  const payload={content:'synthetic old desktop draft'}
  const old=getOrCreateIdempotencyKey('clock-legacy','text',payload,storage,2000,()=> 'synthetic-legacy-request','non-browser')
  const [key]=storage.values.keys(),value=storage.getItem(key)
  storage.removeItem(key);storage.setItem(key.replace(':non-browser:',':'),value)
  const next=await import('../src/utils/message-request-outcome.mjs?clock-legacy-reload')
  assert.throws(()=>next.getOrCreateIdempotencyKey('clock-legacy','text',payload,storage,1000,()=> 'unsafe-new-id','fixture-tab'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
  assert.equal(storage.values.size,1)
  assert.equal(next.listPendingIdempotencyKeys('clock-legacy',storage,1000,'fixture-tab')[0]?.requestId,old)
})


test('seller A and B in the same tab cannot reuse, enumerate or clear each other’s pending text/card/media IDs',()=>{
  const storage=new MemoryStorage(),tab='shared-tab'
  let current='A',generation=0,sequence=0
  const bind=account=>{const captured=generation;return bindSellerPendingRequests(account,()=>current===account&&captured===generation,storage,tab)}
  const a=bind('A'), ids={}
  for(const action of ['text','card','media']){
    const payload={action,content:'same synthetic content'}
    ids[action]=a.getOrCreateIdempotencyKey('77',action,payload,100,()=>`a-${++sequence}`)
  }
  current='B';generation++
  const b=bind('B')
  assert.deepEqual(a.listPendingIdempotencyKeys('77'),[])
  assert.deepEqual(b.listPendingIdempotencyKeys('77'),[])
  for(const action of ['text','card','media']){
    const payload={action,content:'same synthetic content'}
    assert.throws(()=>a.getOrCreateIdempotencyKey('77',action,payload,200,()=> 'stale'),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
    const id=b.getOrCreateIdempotencyKey('77',action,payload,200,()=>`b-${++sequence}`)
    assert.notEqual(id,ids[action])
    assert.equal(b.clearIdempotencyKey('77',action,payload,ids[action]),false)
    assert.equal(b.clearIdempotencyKeyByRequestId('77',action,ids[action]),false)
    assert.equal(a.clearIdempotencyKeyByRequestId('77',action,id),false)
  }
  assert.equal(b.listPendingIdempotencyKeys('77').length,3)
  current='A';generation++
  const aAgain=bind('A')
  assert.deepEqual(aAgain.listPendingIdempotencyKeys('77').map(row=>row.requestId).sort(),Object.values(ids).sort())
  assert.throws(()=>a.getOrCreateIdempotencyKey('77','text',{action:'text',content:'same synthetic content'},300),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(aAgain.getOrCreateIdempotencyKey('77','text',{action:'text',content:'same synthetic content'},300,()=> 'new'),ids.text)
  // A late exact receipt can clear A's record, not B's record.
  assert.equal(a.clearIdempotencyKeyByRequestId('77','text',ids.text),true)
  assert.equal(aAgain.listPendingIdempotencyKeys('77').length,2)
  current='B'
  assert.equal(b.clearIdempotencyKeyByRequestId('77','text',ids.text),false)
  const bAgain=bind('B')
  assert.equal(bAgain.listPendingIdempotencyKeys('77').length,3)
})

test('old unowned tab and global records are never claimed, status-queried, replaced or cleared after account upgrade',()=>{
  for(const legacyGlobal of [false,true]){
    const storage=new MemoryStorage(),tab='same-tab',payload={content:'old outstanding reply'}
    const old=getOrCreateIdempotencyKey('42','text',payload,storage,100,()=> 'old-unknown-seller',tab)
    if(legacyGlobal){const [key]=storage.values.keys();const value=storage.getItem(key);storage.removeItem(key);storage.setItem(key.replace(':'+tab+':',':'),value)}
    const snapshot=new Map(storage.values)
    for(const account of ['A','B']){
      const bound=bindSellerPendingRequests(account,()=>true,storage,tab)
      assert.deepEqual(bound.listPendingIdempotencyKeys('42'),[])
      assert.throws(()=>bound.getOrCreateIdempotencyKey('42','text',payload,200,()=> 'unsafe replacement'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED'&&/未记录所属卖家/.test(e.message))
      assert.equal(bound.clearIdempotencyKey('42','text',payload,old),false)
      assert.equal(bound.clearIdempotencyKeyByRequestId('42','text',old),false)
      assert.deepEqual(storage.values,snapshot)
      const other=bound.getOrCreateIdempotencyKey('42','text',{content:'new intentional different reply'},200,()=> 'new-'+account)
      assert.equal(bound.clearIdempotencyKeyByRequestId('42','text',other),true)
    }
  }
})

test('missing seller, stale session and delimiter-bearing account names cannot cross pending storage scope',()=>{
  const storage=new MemoryStorage(),p={content:'synthetic'}
  for(const owner of [undefined,null,'','  ']){
    const b=bindSellerPendingRequests(owner,()=>true,storage,'tab')
    assert.throws(()=>b.getOrCreateIdempotencyKey('7','text',p),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
    assert.deepEqual(b.listPendingIdempotencyKeys('7'),[])
  }
  const a=bindSellerPendingRequests('a:b',()=>true,storage,'tab')
  const b=bindSellerPendingRequests('a',()=>true,storage,'tab')
  const first=a.getOrCreateIdempotencyKey('c','text',p,100,()=> 'first')
  const second=b.getOrCreateIdempotencyKey('b:c','text',p,100,()=> 'second')
  assert.notEqual(first,second)
  assert.equal(a.clearIdempotencyKeyByRequestId('c','text',second),false)
  assert.equal(b.clearIdempotencyKeyByRequestId('b:c','text',first),false)
})
