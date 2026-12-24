import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearPendingPublicChatRequest,
  getPendingPublicChatRequest,
  getPendingPublicChatRequestAtomic,
  clearPendingPublicChatRequestAtomic,
  listPendingPublicChatRequestsAtomic,
  listPendingPublicChatRequests,
  readPendingPublicChatRequest,
} from '../src/utils/publicChatIdempotency.mjs'

function memoryStorage() {
  const values = new Map()
  return {
    get length() { return values.size },
    key: index => Array.from(values.keys())[index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  }
}

test('retries with the same chat, operation and payload reuse the durable request ID', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const first = getPendingPublicChatRequest(storage, 7, 'text', { content: 'hello' }, createId, 1000)
  const retry = getPendingPublicChatRequest(storage, 7, 'text', { content: 'hello' }, createId, 2000)
  assert.equal(first.requestId, retry.requestId)
  assert.equal(next, 1)
  assert.equal(readPendingPublicChatRequest(storage, 7, 'text', undefined, 3000).requestId, first.requestId)
  assert.equal(storage.getItem(first.key).includes('hello'), false,
    'Pending local storage must not retain buyer message content in plaintext.')
})

test('different unresolved payloads in the same chat and action keep independent request IDs', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const first = getPendingPublicChatRequest(storage, 7, 'text', { content: 'first' }, createId, 1000)
  const second = getPendingPublicChatRequest(storage, 7, 'text', { content: 'second' }, createId, 2000)
  assert.notEqual(first.requestId, second.requestId)
  const pending = listPendingPublicChatRequests(storage, 7, 3000)
  assert.deepEqual(pending.map(item => item.requestId), [first.requestId, second.requestId])
  assert.ok(pending.every(item => item.kind === 'text'))
  clearPendingPublicChatRequest(storage, first)
  assert.deepEqual(listPendingPublicChatRequests(storage, 7, 3000).map(item => item.requestId), [second.requestId])
})

test('legacy single-key pending records remain readable and do not get overwritten by another payload', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const legacyKey = 'koshop_public_chat_pending:7:text'
  storage.setItem(legacyKey, JSON.stringify({ requestId: 'legacy-request-00000000', signature: 'legacy-signature', createdAt: 1000 }))
  const first = getPendingPublicChatRequest(storage, 7, 'text', { content: 'different' }, createId, 2000)
  assert.equal(storage.getItem(legacyKey).includes('legacy-request-00000000'), true)
  assert.notEqual(first.key, legacyKey)
  assert.equal(listPendingPublicChatRequests(storage, 7, 3000).length, 2)
})

test('different payloads and different chat sessions never share an idempotency key', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const first = getPendingPublicChatRequest(storage, 7, 'text', { content: 'hello' }, createId, 1000)
  const changed = getPendingPublicChatRequest(storage, 7, 'text', { content: 'world' }, createId, 2000)
  const otherChat = getPendingPublicChatRequest(storage, 8, 'text', { content: 'hello' }, createId, 2000)
  assert.notEqual(first.requestId, changed.requestId)
  assert.notEqual(first.requestId, otherChat.requestId)
})

test('a successful operation clears its pending key so intentional identical sends get a new ID', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const first = getPendingPublicChatRequest(storage, 7, 'card', { productId: 'p1' }, createId, 1000)
  clearPendingPublicChatRequest(storage, first)
  const second = getPendingPublicChatRequest(storage, 7, 'card', { productId: 'p1' }, createId, 2000)
  assert.notEqual(first.requestId, second.requestId)
})

test('pending request IDs survive the full 30-day server ledger window', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const first = getPendingPublicChatRequest(storage, 7, 'media', { file: 'a' }, createId, 1000)
  const afterOneDay = getPendingPublicChatRequest(storage, 7, 'media', { file: 'a' }, createId, 1000 + 24 * 60 * 60 * 1000 + 1)
  const beforeServerExpiry = getPendingPublicChatRequest(storage, 7, 'media', { file: 'a' }, createId, 1000 + 29 * 24 * 60 * 60 * 1000)
  assert.equal(afterOneDay.requestId, first.requestId)
  assert.equal(beforeServerExpiry.requestId, first.requestId)
  assert.equal(next, 1)
})

test('startup reconciliation prunes only expired pending keys without skipping adjacent entries', () => {
  const storage = memoryStorage()
  const prefix = 'koshop_public_chat_pending:7:text:'
  const stale = timestamp => JSON.stringify({
    requestId: `request-${timestamp}-000000000000`,
    signature: `signature-${timestamp}`,
    createdAt: timestamp
  })
  storage.setItem(prefix + 'expired-a', stale(1000))
  storage.setItem(prefix + 'expired-b', stale(2000))
  storage.setItem('koshop_public_chat_pending:8:text:expired-other-chat', stale(1000))
  const active = getPendingPublicChatRequest(storage, 7, 'text', { content: 'active' }, () => 'active-request-000000000000', 1000 + 31 * 24 * 60 * 60 * 1000)
  const futureKey = prefix + 'future'
  storage.setItem(futureKey, JSON.stringify({
    requestId: 'future-request-000000000000',
    signature: 'future-signature',
    createdAt: 1000 + 40 * 24 * 60 * 60 * 1000
  }))

  const pending = listPendingPublicChatRequests(storage, 7, 1000 + 31 * 24 * 60 * 60 * 1000)
  assert.deepEqual(pending.map(item => item.requestId), [active.requestId, 'future-request-000000000000'],
    'Future-dated unresolved requests remain available for status reconciliation.')
  assert.equal(storage.getItem(prefix + 'expired-a'), null)
  assert.equal(storage.getItem(prefix + 'expired-b'), null)
  assert.ok(storage.getItem('koshop_public_chat_pending:8:text:expired-other-chat'))
  assert.ok(storage.getItem(futureKey))
})

test('expired and storage-restricted pending entries fail safely', () => {
  const storage = memoryStorage()
  let next = 0
  const createId = () => `request-${++next}-000000000000`
  const first = getPendingPublicChatRequest(storage, 7, 'media', { file: 'a' }, createId, 1000)
  const expired = getPendingPublicChatRequest(storage, 7, 'media', { file: 'a' }, createId, 1000 + 30 * 24 * 60 * 60 * 1000 + 1)
  assert.notEqual(first.requestId, expired.requestId)
  const unavailable = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') } }
  assert.throws(
    () => getPendingPublicChatRequest(unavailable, 7, 'text', { content: 'x' }, createId, 5000),
    error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
  const noOpStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  assert.throws(
    () => getPendingPublicChatRequest(noOpStorage, 7, 'text', { content: 'x' }, createId, 5000),
    error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
  const mismatchedStorage = {
    getItem: () => JSON.stringify({ requestId: 'different-request-000000000000', signature: 'wrong', createdAt: 5000 }),
    setItem: () => {},
    removeItem: () => {}
  }
  assert.throws(
    () => getPendingPublicChatRequest(mismatchedStorage, 7, 'text', { content: 'x' }, createId, 5000),
    error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
})

test('startup cleanup preserves unknown pending records even when their timestamp looks expired', () => {
  const storage = memoryStorage()
  const prefix = 'koshop_public_chat_pending:7:text:'
  const known = { requestId: 'request-000000000000', signature: 'known', createdAt: 1000 }
  const unknown = [
    { ...known, createdAt: null },
    { ...known, createdAt: '1000' },
    { ...known, createdAt: false },
    { unknownLegacyField: 'keep', createdAt: 1000 },
    { ...known, signature: '' }
  ].map(record => JSON.stringify(record))
  unknown.forEach((raw, index) => storage.setItem(prefix + index, raw))
  storage.setItem(prefix + 'recognized', JSON.stringify(known))
  const now = 1000 + 30 * 24 * 60 * 60 * 1000 + 1
  listPendingPublicChatRequests(storage, 7, now)
  assert.deepEqual(unknown.map((_, index) => storage.getItem(prefix + index)), unknown)
  assert.equal(storage.getItem(prefix + 'recognized'), null)
})


test('a delayed receipt cannot clear the pending record for another request at the same key', () => {
  const storage = memoryStorage()
  const payload = { content: 'same retry content' }
  const first = getPendingPublicChatRequest(storage, 7, 'text', payload, () => 'first-request', 1000)
  const now = 1000 + 30 * 24 * 60 * 60 * 1000 + 1
  const second = getPendingPublicChatRequest(storage, 7, 'text', payload, () => 'second-request', now)
  assert.equal(first.key, second.key)
  clearPendingPublicChatRequest(storage, first)
  assert.equal(readPendingPublicChatRequest(storage, 7, 'text', payload, now)?.requestId, second.requestId)
  clearPendingPublicChatRequest(storage, second)
  assert.equal(readPendingPublicChatRequest(storage, 7, 'text', payload, now), null)
})


test('expiry cleanup does not delete a record refreshed after the scan', () => {
  const storage = memoryStorage()
  const key = 'koshop_public_chat_pending:7:text:stale'
  const expired = JSON.stringify({ requestId: 'expired-request', signature: 'old', createdAt: 1000 })
  const refreshed = JSON.stringify({ requestId: 'fresh-request', signature: 'new', createdAt: 1000 + 31 * 24 * 60 * 60 * 1000 })
  storage.setItem(key, expired)
  const secondKey = 'koshop_public_chat_pending:7:text:second'
  storage.setItem(secondKey, refreshed)
  const originalGetItem = storage.getItem
  storage.getItem = name => {
    // Refresh the first key while traversing another key, before pruning.
    if (name === secondKey) storage.setItem(key, refreshed)
    return originalGetItem(name)
  }
  listPendingPublicChatRequests(storage, 7, 1000 + 31 * 24 * 60 * 60 * 1000)
  assert.equal(originalGetItem(key), refreshed)
})

test('failed storage write does not remove a pre-existing expired record', () => {
  const backing = memoryStorage()
  const payload = { content: 'same payload' }
  const first = getPendingPublicChatRequest(backing, 7, 'text', payload, () => 'old-request', 1000)
  const expired = JSON.stringify({
    requestId: first.requestId,
    signature: JSON.parse(backing.getItem(first.key)).signature,
    createdAt: 1000
  })
  backing.setItem(first.key, expired)
  const storage = {
    get length() { return backing.length },
    key: index => backing.key(index),
    getItem: key => backing.getItem(key),
    setItem: () => { throw new Error('quota exceeded') },
    removeItem: key => backing.removeItem(key)
  }
  assert.throws(
    () => getPendingPublicChatRequest(storage, 7, 'text', payload, () => 'new-request', 1000 + 31 * 24 * 60 * 60 * 1000),
    error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  )
  assert.equal(backing.getItem(first.key), expired)
})

test('expiry cleanup pairs the expiration decision with the exact bytes observed by the scan', () => {
  const backing = memoryStorage()
  const payload = { content: 'retry after tab refresh' }
  const first = getPendingPublicChatRequest(backing, 7, 'text', payload, () => 'older-request', 1000)
  const oldValue = backing.getItem(first.key)
  const now = 1000 + 30 * 24 * 60 * 60 * 1000 + 1
  const freshValue = JSON.stringify({ ...JSON.parse(oldValue), requestId: 'newer-request', createdAt: now })
  let reads = 0
  let refreshed = false
  const storage = {
    get length() { return backing.length },
    key: index => backing.key(index),
    getItem(key) {
      const value = backing.getItem(key)
      if (key === first.key && ++reads === 2) {
        backing.setItem(key, freshValue)
        refreshed = true
      }
      return value
    },
    removeItem: key => backing.removeItem(key)
  }
  listPendingPublicChatRequests(storage, 7, now)
  assert.equal(refreshed, true)
  assert.equal(backing.getItem(first.key), freshValue)
})

test('clock rollback preserves the buyer send ID without issuing a second send', () => {
  for (const kind of ['text', 'card', 'media']) {
    const storage = memoryStorage()
    let created = 0
    const createId = () => `request-${++created}-000000000000`
    const payload = { value: kind }
    const first = getPendingPublicChatRequest(storage, 7, kind, payload, createId, 5000)
    const snapshot = storage.getItem(first.key)
    assert.throws(() => getPendingPublicChatRequest(storage, 7, kind, payload, createId, 4000),
      error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE' && /时间/.test(error.message))
    assert.equal(created, 1)
    assert.equal(storage.getItem(first.key), snapshot)
    assert.deepEqual(listPendingPublicChatRequests(storage, 7, 4000).map(x => x.requestId), [first.requestId])
    assert.equal(getPendingPublicChatRequest(storage, 7, kind, payload, createId, 5001).requestId, first.requestId)
    clearPendingPublicChatRequest(storage, first)
    assert.notEqual(getPendingPublicChatRequest(storage, 7, kind, payload, createId, 4000).requestId, first.requestId,
      'Confirmed sends may be followed by an intentional identical send even after a clock rollback.')
  }
})

test('clock rollback blocks a matching legacy record while retaining its status lookup', () => {
  const storage = memoryStorage()
  const payload = { content: 'legacy retry' }
  const first = getPendingPublicChatRequest(storage, 7, 'text', payload, () => 'legacy-request-000000', 5000)
  const oldKey = 'koshop_public_chat_pending:7:text'
  const snapshot = storage.getItem(first.key)
  storage.setItem(oldKey, snapshot)
  storage.removeItem(first.key)
  assert.throws(() => getPendingPublicChatRequest(storage, 7, 'text', payload, () => {
    throw new Error('must not allocate')
  }, 4000), error => error.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(storage.getItem(oldKey), snapshot)
  assert.equal(storage.getItem(first.key), null)
  assert.deepEqual(listPendingPublicChatRequests(storage, 7, 4000).map(x => x.requestId), [first.requestId])
})

test('transient read error or malformed pending key never replaces an unresolved send',()=>{
  for(const kind of ['text','card','media']){
    const storage=memoryStorage(),payload={value:kind}
    const first=getPendingPublicChatRequest(storage,7,kind,payload,()=> 'original-request',1000)
    const read=storage.getItem, original=read(first.key)
    let allocated=0
    const allocate=()=>{allocated++;return 'duplicate-request'}
    let fail=true
    storage.getItem=key=>{
      if(key===first.key&&fail){fail=false;throw Error('temporary storage read failure')}
      return read(key)
    }
    assert.throws(()=>getPendingPublicChatRequest(storage,7,kind,payload,allocate,2000), error=>error.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
    assert.equal(read(first.key),original)
    for(const bad of ['{broken','null',JSON.stringify({...JSON.parse(original),createdAt:'1000'}),JSON.stringify({...JSON.parse(original),signature:'wrong'})]){
      storage.setItem(first.key,bad)
      assert.throws(()=>getPendingPublicChatRequest(storage,7,kind,payload,allocate,2000), error=>error.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
      assert.equal(read(first.key),bad)
    }
    assert.equal(allocated,0)
    storage.setItem(first.key,original)
    assert.equal(getPendingPublicChatRequest(storage,7,kind,payload,allocate,2000).requestId, first.requestId)
  }
})
test('malformed legacy record and observed concurrent update block a fresh allocation',()=>{
  const storage=memoryStorage(),payload={content:'same'}
  const first=getPendingPublicChatRequest(storage,7,'text',payload,()=> 'original-request',1000)
  const raw=storage.getItem(first.key),read=storage.getItem
  storage.removeItem(first.key)
  const oldKey='koshop_public_chat_pending:7:text'
  storage.setItem(oldKey,'{unrecognized')
  const allocate=()=>{throw Error('must not allocate')}
  assert.throws(()=>getPendingPublicChatRequest(storage,7,'text',payload,allocate,2000), error=>error.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(read(oldKey),'{unrecognized')
  storage.removeItem(oldKey)
  let reads=0
  storage.getItem=key=>{
    if(key===first.key&&++reads===2)storage.setItem(first.key,raw)
    return read(key)
  }
  assert.throws(()=>getPendingPublicChatRequest(storage,7,'text',payload,allocate,2000), error=>error.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(read(first.key),raw)
})

test('stored metadata cannot redirect receipt cleanup to another storage record',()=>{
 const storage=memoryStorage(),payload={content:'same'}
 const first=getPendingPublicChatRequest(storage,7,'text',payload,()=> 'request-1',1000)
 const other=getPendingPublicChatRequest(storage,8,'text',payload,()=> 'request-1',1000)
 storage.setItem(first.key,JSON.stringify({...JSON.parse(storage.getItem(first.key)),key:other.key}))
 const retry=getPendingPublicChatRequest(storage,7,'text',payload,()=> 'request-2',2000)
 assert.equal(retry.key,first.key)
 assert.equal(readPendingPublicChatRequest(storage,7,'text',payload,2000).key,first.key)
 clearPendingPublicChatRequest(storage,retry)
 assert.equal(storage.getItem(first.key),null)
 assert.ok(storage.getItem(other.key))
})


// Previous releases indexed pending card records by the JSON representation
// of IDs. Seed the actual old fingerprint rather than creating it through
// the updated implementation.
function legacyCardSignature(payload) {
  const input=JSON.stringify(payload)
  let hash=14695981039346656037n
  for(let i=0;i<input.length;i++)hash=BigInt.asUintN(64,(hash^BigInt(input.charCodeAt(i)))*1099511628211n)
  return hash.toString(16).padStart(16,'0')
}

test('numeric and exact decimal string card IDs are the same pending selection across old/new APIs',()=>{
  const storage=memoryStorage()
  let allocations=0
  const create=()=> 'new-card-request-'+(++allocations)+'-000000'
  for(const [type,field] of [['product_card','productId'],['order_card','orderId']]){
    const numeric={type,[field]:42},string={type,[field]:'42'}
    const signature=legacyCardSignature(numeric),key='koshop_public_chat_pending:7:card:'+signature
    const prior='old-'+type+'-0000000000'
    storage.setItem(key,JSON.stringify({requestId:prior,signature,createdAt:1000}))
    const pending=getPendingPublicChatRequest(storage,7,'card',string,create,2000)
    assert.deepEqual(pending,{key,requestId:prior})
    assert.equal(readPendingPublicChatRequest(storage,7,'card',string,2000).requestId,prior)
    clearPendingPublicChatRequest(storage,pending)
    const first=getPendingPublicChatRequest(storage,7,'card',numeric,create,2000)
    assert.deepEqual(getPendingPublicChatRequest(storage,7,'card',string,create,3000),first)
    clearPendingPublicChatRequest(storage,first)
  }
  assert.equal(allocations,2)
})

test('legacy one-key numeric alias and two competing aliases resolve without allocating a new card ID',()=>{
  const storage=memoryStorage()
  const numeric={type:'product_card',productId:42},string={type:'product_card',productId:'42'}
  const nSig=legacyCardSignature(numeric),sSig=legacyCardSignature(string)
  const legacyKey='koshop_public_chat_pending:7:card'
  storage.setItem(legacyKey,JSON.stringify({requestId:'legacy-card-000000001',signature:nSig,createdAt:1000}))
  const never=()=>{throw Error('must not allocate')}
  assert.equal(getPendingPublicChatRequest(storage,7,'card',string,never,2000).key,legacyKey)
  storage.removeItem(legacyKey)
  const prefix=legacyKey+':'
  storage.setItem(prefix+nSig,JSON.stringify({requestId:'numeric-card-000001',signature:nSig,createdAt:1000}))
  storage.setItem(prefix+sSig,JSON.stringify({requestId:'string-card-0000001',signature:sSig,createdAt:1000}))
  assert.throws(()=>getPendingPublicChatRequest(storage,7,'card',string,never,2000),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.deepEqual(listPendingPublicChatRequests(storage,7,2000).map(x=>x.requestId).sort(),['numeric-card-000001','string-card-0000001'])
})

test('exact large string card ID is never converted to an unsafe numeric alias',()=>{
  const storage=memoryStorage()
  let n=0
  const create=()=> 'exact-card-request-'+(++n)+'-000000'
  const a=getPendingPublicChatRequest(storage,7,'card',{type:'order_card',orderId:'9007199254740992'},create,1000)
  const b=getPendingPublicChatRequest(storage,7,'card',{type:'order_card',orderId:'9007199254740993'},create,1000)
  assert.notEqual(a.requestId,b.requestId)
  assert.equal(getPendingPublicChatRequest(storage,7,'card',{type:'order_card',orderId:'9007199254740992'},create,2000).requestId,a.requestId)
})


test('observed concurrent legacy numeric alias update refuses a new card allocation',()=>{
  const backing=memoryStorage()
  const numeric={type:'product_card',productId:42}
  const signature=legacyCardSignature(numeric)
  const alias='koshop_public_chat_pending:7:card:'+signature
  let reads=0,allocations=0
  const raw=JSON.stringify({requestId:'other-tab-card-000001',signature,createdAt:1000})
  const storage={...backing,getItem(key){
    if(key===alias&&++reads===2)backing.setItem(key,raw)
    return backing.getItem(key)
  }}
  assert.throws(()=>getPendingPublicChatRequest(storage,7,'card',{type:'product_card',productId:'42'},()=>{allocations++;return 'new-card-request-00001'},2000),
    e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(allocations,0)
  assert.equal(backing.getItem(alias),raw)
})

function fixtureLockManager() {
  let tail=Promise.resolve()
  const names=[]
  return {names,request(name,options,callback){
    names.push(name)
    const job=tail.then(()=>{
      if(options.signal?.aborted)throw Object.assign(Error('aborted'),{name:'AbortError'})
      return callback()
    })
    tail=job.catch(()=>{})
    return job
  }}
}

test('shared browser lock allocates one durable request for competing tabs',async()=>{
  const storage=memoryStorage(),lockManager=fixtureLockManager()
  let allocated=0
  const create=()=>`request-${++allocated}-000000000000`
  const first=getPendingPublicChatRequestAtomic(storage,7,'card',{type:'product_card',productId:42},create,{lockManager})
  const second=getPendingPublicChatRequestAtomic(storage,7,'card',{type:'product_card',productId:'42'},create,{lockManager})
  const results=await Promise.all([first,second])
  assert.equal(allocated,1)
  assert.deepEqual(results[0],results[1])
  assert.deepEqual(lockManager.names,['koshop_public_chat_send:7','koshop_public_chat_send:7'])
})

test('old account waiting for a browser lock does not allocate a request',async()=>{
  const storage=memoryStorage(),lockManager=fixtureLockManager()
  let release;const gate=new Promise(done=>release=done)
  const held=lockManager.request('koshop_public_chat_send:7',{},()=>gate)
  const controller=new AbortController()
  let allocated=0
  const pending=getPendingPublicChatRequestAtomic(storage,7,'text',{content:'old'},()=>{allocated++;return 'request-old-0000000000'},{lockManager,signal:controller.signal})
  controller.abort();release();await held
  await assert.rejects(pending,e=>e.name==='AbortError')
  assert.equal(allocated,0)
  assert.equal(storage.length,0)
})

function fixtureIndexedDb() {
  let tail=Promise.resolve(),transactions=0
  return {get transactions(){return transactions},open(){
    const opening={}
    queueMicrotask(()=>{
      opening.result={close(){},transaction(name,mode){
        assert.equal(name,'mutex');assert.equal(mode,'readwrite')
        transactions++
        let aborted=false,release
        const previous=tail
        tail=new Promise(done=>release=done)
        const tx={abort(){aborted=true;release();queueMicrotask(()=>tx.onabort?.())},objectStore(){
          return {get(key){
            assert.equal(key,'mutex')
            const req={}
            previous.then(()=>{
              if(aborted)return
              req.onsuccess?.()
              if(!aborted){tx.oncomplete?.();release()}
            })
            return req
          }}
        }}
        return tx
      }}
      opening.onsuccess?.()
    })
    return opening
  }}
}

test('IndexedDB readwrite mutex is the cross-tab fallback, not unchecked allocation',async()=>{
  const storage=memoryStorage(),indexedDB=fixtureIndexedDb()
  let allocated=0;const create=()=>`request-${++allocated}-000000000000`
  const results=await Promise.all([1,2].map(()=>getPendingPublicChatRequestAtomic(storage,8,'text',{content:'same'},create,{indexedDB})))
  assert.equal(indexedDB.transactions,2)
  assert.equal(allocated,1)
  assert.deepEqual(results[0],results[1])
  await assert.rejects(getPendingPublicChatRequestAtomic(storage,8,'text',{content:'different'},create,{}),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(allocated,1,'No safe cross-tab lock means no new request ID')
})

test('allocation, acknowledgement removal and expiry pruning share one chat lock',async()=>{
 const storage=memoryStorage(),lockManager=fixtureLockManager()
 let allocated=0;const create=()=>`request-${++allocated}-000000000000`
 const first=await getPendingPublicChatRequestAtomic(storage,7,'text',{content:'same'},create,{lockManager})
 await Promise.all([
   clearPendingPublicChatRequestAtomic(storage,7,first,{lockManager}),
   getPendingPublicChatRequestAtomic(storage,7,'text',{content:'same'},create,{lockManager})
 ])
 assert.equal(allocated,2,'Intentional same-text send after verified clear allocates a new request')
 await clearPendingPublicChatRequestAtomic(storage,7,first,{lockManager})
 const records=await listPendingPublicChatRequestsAtomic(storage,7,{lockManager})
 assert.equal(records.length,1,'Late old clear must not remove the new token')
 assert.notEqual(records[0].requestId,first.requestId)
 assert.ok(lockManager.names.every(name=>name==='koshop_public_chat_send:7'))
})

test('competing tab at last storage recheck cannot replace a freshly allocated token',async()=>{
  const raw=memoryStorage(),lockManager=fixtureLockManager()
  const legacy='koshop_public_chat_pending:7:text'
  let reads=0,other,created=0
  const create=()=>`request-tab-${++created}-fixture`
  const storage={get length(){return raw.length},key:raw.key,setItem:raw.setItem,removeItem:raw.removeItem,getItem(key){
    const value=raw.getItem(key)
    if(key===legacy&&++reads===2)other=getPendingPublicChatRequestAtomic(raw,7,'text',{content:'fixture'},create,{lockManager})
    return value
  }}
  const first=await getPendingPublicChatRequestAtomic(storage,7,'text',{content:'fixture'},create,{lockManager})
  assert.ok(other,'The second tab attempted at the last pre-write recheck')
  assert.deepEqual(await other,first)
  assert.equal(created,1,'Only the shared lock owner can allocate')
})
test('read-only enumeration retains expired storage until shared-lock pruning',async()=>{
  const storage=memoryStorage(),lockManager=fixtureLockManager()
  const old=await getPendingPublicChatRequestAtomic(storage,7,'text',{content:'old'},()=> 'request-expired-fixture',{lockManager,now:()=>1})
  const expired=31*24*60*60*1000
  assert.deepEqual(listPendingPublicChatRequests(storage,7,expired,false),[])
  assert.ok(storage.getItem(old.key),'Read-only path cannot delete a key')
  assert.deepEqual(await listPendingPublicChatRequestsAtomic(storage,7,{lockManager,now:()=>expired}),[])
  assert.equal(storage.getItem(old.key),null)
})
