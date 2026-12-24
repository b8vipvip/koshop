const MAX_PENDING_AGE_MS = 30 * 24 * 60 * 60 * 1000

export function publicChatPendingKey(chatId, kind, signature = '') {
  const base = `koshop_public_chat_pending:${Number(chatId)}:${String(kind)}`
  return signature ? `${base}:${String(signature)}` : base
}

function payloadFingerprint(payload) {
  const input = JSON.stringify(payload)
  let hash = 14695981039346656037n
  for (let index = 0; index < input.length; index++) {
    hash ^= BigInt(input.charCodeAt(index))
    hash = BigInt.asUintN(64, hash * 1099511628211n)
  }
  return hash.toString(16).padStart(16, '0')
}

// Product/order IDs from old chat context may be numeric, while newer APIs
// return exact decimal strings. A value-representation change is not a new
// card send. Preserve every prior keyed/legacy signature during the transition.
function pendingPayloadFingerprints(kind, payload) {
  const original=payloadFingerprint(payload)
  if (kind!=='card'||!payload||typeof payload!=='object'||Array.isArray(payload)) return [original]
  const type=payload.type
  const field=type==='product_card'?'productId':type==='order_card'?'orderId':null
  if (!field||Object.keys(payload).length!==2||!Object.hasOwn(payload,field)) return [original]
  const value=payload[field]
  if (!(typeof value==='string'&&value!==''||Number.isSafeInteger(value)&&value>0)) return [original]
  const exact=String(value)
  const canonical=payloadFingerprint({type,[field]:exact})
  const number=Number(exact)
  const numeric=Number.isSafeInteger(number)&&number>0&&String(number)===exact
    ?payloadFingerprint({type,[field]:number}):canonical
  return [...new Set([canonical,numeric,original])]
}

function validPendingRecord(record, now = Date.now()) {
  return Boolean(record && typeof record === 'object'
    && typeof record.requestId === 'string' && record.requestId
    && typeof record.signature === 'string' && record.signature
    && Number.isSafeInteger(record.createdAt) && record.createdAt > 0
    && now - Number(record.createdAt) <= MAX_PENDING_AGE_MS)
}

function readStoredRecord(storage, key, now = Date.now()) {
  try {
    const value = JSON.parse(storage.getItem(key) || 'null')
    if (!validPendingRecord(value, now)) return null
    return { ...value, key }
  } catch {
    return null
  }
}

/**
 * List every unresolved buyer send for this chat. The old single-key format
 * (chatId/kind) is still recognized so upgrades do not lose pending retries.
 */
export function listPendingPublicChatRequests(storage, chatId, now = Date.now(), prune = true) {
  const prefix = `koshop_public_chat_pending:${Number(chatId)}:`
  const records = []
  const expiredKeys = []
  try {
    // Snapshot keys before deleting: Storage indices shift after removeItem().
    const keys = []
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (key && key.startsWith(prefix)) keys.push(key)
    }

    for (const key of keys) {
      const kind = key.slice(prefix.length).split(':', 1)[0]
      if (!['text', 'card', 'media'].includes(kind)) continue
      const record = readStoredRecord(storage, key, now)
      if (record) {
        records.push({ ...record, kind })
        continue
      }

      // Prune only clearly expired records. Future timestamps are retained to
      // tolerate a local clock moving backwards; malformed records are left
      // untouched rather than risking deletion of an unknown legacy format.
      try {
        const storedValue = storage.getItem(key)
        const raw = JSON.parse(storedValue || 'null')
        const createdAt = raw?.createdAt
        if (typeof raw?.requestId === 'string' && raw.requestId
          && typeof raw.signature === 'string' && raw.signature
          && Number.isSafeInteger(createdAt) && createdAt > 0 && now >= createdAt
          && now - createdAt > MAX_PENDING_AGE_MS) {
          expiredKeys.push({ key, raw: storedValue })
        }
      } catch {}
    }

    // Re-read before deletion: another tab may have refreshed the same key
    // after the initial scan. Never delete a record that changed meanwhile.
    for (const { key, raw } of prune?expiredKeys:[]) {
      if (storage.getItem(key) === raw) storage.removeItem(key)
    }
  } catch {}
  return records.sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
}

export function readPendingPublicChatRequest(storage, chatId, kind, payload, now = Date.now()) {
  if (payload !== undefined) {
    const signatures=pendingPayloadFingerprints(kind,payload)
    const records=signatures.map(signature=>readStoredRecord(storage,publicChatPendingKey(chatId,kind,signature),now))
      .filter((record,index)=>record&&record.signature===signatures[index])
    if (signatures.length===1&&records.length) return records[0]
    // Compatibility with the legacy one-record-per-kind key.
    const legacy=readStoredRecord(storage,publicChatPendingKey(chatId,kind),now)
    if (legacy&&signatures.includes(legacy.signature)) records.push(legacy)
    return records.length===1?records[0]:null
  }
  return listPendingPublicChatRequests(storage, chatId, now, false)
    .filter(record => record.kind === String(kind))
    .at(-1) || null
}

function pendingStorageError(message = '浏览器无法安全保存发送凭证，请允许本站使用本地存储后重试。') {
  const error = new Error(message)
  error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
  return error
}

// Sending is stricter than background status enumeration. A failed read or
// unrecognized existing record is not evidence that no request was sent.
function readPendingForSend(storage, key, signature, legacy, now) {
  let raw, value
  try {
    raw = storage.getItem(key)
    if (raw === null) return { raw, record: null }
    value = JSON.parse(raw)
  } catch {
    throw pendingStorageError('无法读取上一次发送凭证，请勿重复发送。')
  }
  const recognized = value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.requestId === 'string' && value.requestId
    && typeof value.signature === 'string' && value.signature
    && Number.isSafeInteger(value.createdAt) && value.createdAt > 0
  const accepted=Array.isArray(signature)?signature:[signature]
  if (!recognized || (!legacy && !accepted.includes(value.signature))) {
    throw pendingStorageError('上一次发送凭证格式异常，请勿重复发送。')
  }
  return { raw, record: accepted.includes(value.signature) && validPendingRecord(value, now) ? { ...value, key } : null }
}

export function getPendingPublicChatRequest(storage, chatId, kind, payload, createId, now = Date.now()) {
  const signatures=pendingPayloadFingerprints(kind,payload)
  const signature=signatures[0]
  const key=publicChatPendingKey(chatId,kind,signature)
  const legacyKey=publicChatPendingKey(chatId,kind)
  const candidates=signatures.map(sig=>{
    const candidateKey=publicChatPendingKey(chatId,kind,sig)
    return {key:candidateKey,...readPendingForSend(storage,candidateKey,sig,false,now)}
  })
  const keyed=candidates[0]
  const legacy=keyed.record&&signatures.length===1?null:readPendingForSend(storage,legacyKey,signatures,true,now)
  const records=[...candidates.map(candidate=>candidate.record),legacy?.record].filter(Boolean)
  if (records.length>1) throw pendingStorageError('同一张卡片存在多个未确认发送凭证，请先确认发送状态。')
  const existing=records[0]
  if (existing) {
    // A clock rollback does not prove that the previous send failed. Retain
    // its ID for status reconciliation and do not issue another send yet.
    if (now < existing.createdAt) {
      throw pendingStorageError('系统时间发生回退，上一条发送尚未确认，请校准时间或等待发送结果后重试。')
    }
    return { key: existing.key, requestId: existing.requestId }
  }

  let requestId, serialized
  try {
    // Storage has no compare-and-swap operation; refuse known concurrent
    // changes before allocating a new ID rather than replacing their record.
    if (candidates.some(candidate=>storage.getItem(candidate.key)!==candidate.raw) || storage.getItem(legacyKey) !== legacy.raw) {
      throw pendingStorageError('另一个页面已更新发送凭证，请重新确认发送状态。')
    }
    requestId = createId()
    serialized = JSON.stringify({ requestId, signature, createdAt: now })
    storage.setItem(key, serialized)
    const persisted = readStoredRecord(storage, key, now)
    if (!persisted || persisted.requestId !== requestId || persisted.signature !== signature) {
      throw new Error('Pending request storage did not persist the new request ID')
    }
  } catch (error) {
    // Restore only our own partial write, never another tab's record.
    try {
      if (serialized !== undefined && storage.getItem(key) === serialized) {
        if (keyed.raw === null) storage.removeItem(key)
        else storage.setItem(key, keyed.raw)
      }
    } catch {}
    throw error?.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE' ? error : pendingStorageError()
  }
  return { key, requestId }
}

export function clearPendingPublicChatRequest(storage, { key, requestId }) {
  if (typeof requestId !== 'string' || !requestId) return
  try {
    const stored = JSON.parse(storage.getItem(key) || 'null')
    if (stored?.requestId === requestId) storage.removeItem(key)
  } catch {}
}

// Serialize allocation across real tabs, not just within one component.
// The callback contains only synchronous localStorage work; the network
// request is never held under this lock. Older browsers use an exclusive
// IndexedDB readwrite transaction on a dedicated, empty mutex store.
function abortPendingAllocation() {
  return Object.assign(new Error('发送操作已取消'),{name:'AbortError'})
}

function allocateWithIndexedDb(factory, allocate, signal, timeoutMs=5000) {
  return new Promise((resolve,reject)=>{
    let db,tx,result,timer,settled=false
    const finish=(error)=>{
      if(settled)return
      settled=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      if(error){try{tx?.abort()}catch{}}
      try{db?.close()}catch{}
      if(error)reject(error);else resolve(result)
    }
    const cancel=()=>finish(abortPendingAllocation())
    if(signal?.aborted){cancel();return}
    signal?.addEventListener('abort',cancel,{once:true})
    timer=setTimeout(()=>finish(pendingStorageError('等待其他页面确认发送超时，请稍后重试。')),timeoutMs)
    let opening
    try{opening=factory.open('koshop_public_chat_send_lock_v1',1)}
    catch{finish(pendingStorageError('浏览器无法安全协调多个页面的发送，请重试。'));return}
    opening.onupgradeneeded=()=>{
      if(settled){try{opening.transaction?.abort()}catch{};return}
      try{
        if(!opening.result.objectStoreNames.contains('mutex'))opening.result.createObjectStore('mutex')
      }catch{finish(pendingStorageError('浏览器无法建立发送锁，请重试。'))}
    }
    opening.onerror=opening.onblocked=()=>finish(pendingStorageError('浏览器无法安全协调多个页面的发送，请重试。'))
    opening.onsuccess=()=>{
      db=opening.result
      if(settled){try{db.close()}catch{};return}
      try{
        tx=db.transaction('mutex','readwrite')
        tx.onabort=tx.onerror=()=>finish(pendingStorageError('发送锁异常，请确认上次发送状态后重试。'))
        tx.oncomplete=()=>finish()
        // A readwrite transaction is exclusive across connections, even for
        // a read-only request. Store no customer information or credentials.
        const request=tx.objectStore('mutex').get('mutex')
        request.onsuccess=()=>{
          if(settled)return
          try{result=allocate()}catch(error){finish(error)}
        }
        request.onerror=()=>finish(pendingStorageError('发送锁异常，请重试。'))
      }catch{finish(pendingStorageError('浏览器无法安全协调多个页面的发送，请重试。'))}
    }
  })
}

async function withPendingRequestMutex(chatId,operation,{
  lockManager,indexedDB,signal,isCurrent=()=>true
}={}) {
  const run=()=>{
    if(signal?.aborted||!isCurrent())throw abortPendingAllocation()
    return operation()
  }
  if(signal?.aborted||!isCurrent())throw abortPendingAllocation()
  if(typeof lockManager?.request==='function'){
    // All operations for this chat share one stable lock, including
    // allocation, exact successful-ack clearing and expired-record pruning.
    // Do not switch to a different lock protocol when this one fails.
    const controller=new AbortController()
    let timedOut=false
    const cancel=()=>controller.abort()
    signal?.addEventListener('abort',cancel,{once:true})
    const timer=setTimeout(()=>{timedOut=true;controller.abort()},5000)
    try{
      if(signal?.aborted)cancel()
      return await lockManager.request(`koshop_public_chat_send:${chatId}`,{mode:'exclusive',signal:controller.signal},()=>{
        if(controller.signal.aborted)throw abortPendingAllocation()
        return run()
      })
    }catch(error){
      if(timedOut)throw pendingStorageError('等待其他页面确认发送超时，请稍后重试。')
      if(error?.name==='AbortError'||error?.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')throw error
      throw pendingStorageError('浏览器无法安全协调多个页面的发送，请重试。')
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel)}
  }
  if(typeof indexedDB?.open==='function')return allocateWithIndexedDb(indexedDB,run,signal)
  throw pendingStorageError('当前浏览器不支持安全的跨页面发送锁，请使用支持网页存储的浏览器后重试。')
}

export async function getPendingPublicChatRequestAtomic(storage,chatId,kind,payload,createId,options={}) {
  return withPendingRequestMutex(chatId,()=>getPendingPublicChatRequest(storage,chatId,kind,payload,createId,options.now?.()??Date.now()),options)
}
export async function clearPendingPublicChatRequestAtomic(storage,chatId,pending,options={}) {
  const prefix=`koshop_public_chat_pending:${Number(chatId)}:`
  if(typeof pending?.key!=='string'||!pending.key.startsWith(prefix))throw pendingStorageError('发送凭证与当前会话不匹配')
  return withPendingRequestMutex(chatId,()=>clearPendingPublicChatRequest(storage,pending),options)
}
export async function listPendingPublicChatRequestsAtomic(storage,chatId,options={}) {
  return withPendingRequestMutex(chatId,()=>listPendingPublicChatRequests(storage,chatId,options.now?.()??Date.now(),true),options)
}
