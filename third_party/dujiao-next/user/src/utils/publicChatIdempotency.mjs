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


// localStorage can be stale between renderer processes even under Web Locks.
// The IndexedDB transaction itself owns the authoritative token state. Old
// localStorage records are imported once per chat; never mutate or re-import
// that legacy shadow after migration.
function abortPendingAllocation() {
  return Object.assign(new Error('发送操作已取消'),{name:'AbortError'})
}
function pendingStateStorage(records) {
  return {
    get length(){return records.size},
    key:index=>Array.from(records.keys())[index]??null,
    getItem:key=>records.get(key)??null,
    setItem:(key,value)=>records.set(key,String(value)),
    removeItem:key=>records.delete(key)
  }
}
function snapshotLegacyPending(storage,prefix){
  const records=new Map(),seen=new Set()
  const count=storage.length
  if(!Number.isSafeInteger(count)||count<0||typeof storage.key!=='function')
    throw pendingStorageError('无法读取旧版发送凭证，不能安全开始新的发送。')
  for(let i=0;i<count;i++){
    const key=storage.key(i)
    // Concurrent Storage index movement may repeat or skip an entry.
    if(typeof key!=='string'||seen.has(key))
      throw pendingStorageError('旧版发送凭证正在变化，请关闭旧页面后重试。')
    seen.add(key)
    if(!key.startsWith(prefix))continue
    const value=storage.getItem(key)
    if(typeof value!=='string')
      throw pendingStorageError('旧版发送凭证正在变化，请关闭旧页面后重试。')
    records.set(key,value)
  }
  if(storage.length!==count)throw pendingStorageError('旧版发送凭证正在变化，请关闭旧页面后重试。')
  return records
}
function importLegacyPending(storage,prefix){
  const first=snapshotLegacyPending(storage,prefix)
  const second=snapshotLegacyPending(storage,prefix)
  // A constant storage.length is not evidence that the same pending keys or
  // values were observed. Fail closed before committing authoritative state.
  // This detects observed changes, not atomicity with a legacy writer: the
  // server's protocol rollout gate still must exclude old sending pages.
  if(first.size!==second.size||[...first].some(([key,value])=>second.get(key)!==value))
    throw pendingStorageError('旧版发送凭证正在变化，请关闭旧页面后重试。')
  return second
}
function readPendingState(record,prefix,legacyStorage){
  if(record===undefined)return importLegacyPending(legacyStorage,prefix)
  if(!record||record.version!==1||!Array.isArray(record.records))throw pendingStorageError('发送凭证存储格式异常，请勿重复发送。')
  const records=new Map()
  for(const row of record.records){
    if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[0].startsWith(prefix)||typeof row[1]!=='string'||records.has(row[0]))
      throw pendingStorageError('发送凭证存储格式异常，请勿重复发送。')
    records.set(row[0],row[1])
  }
  return records
}
function transactPendingState(factory,legacyStorage,chatId,operation,{signal,isCurrent=()=>true}={},timeoutMs=5000) {
  const key=String(Number(chatId))
  const prefix=`koshop_public_chat_pending:${key}:`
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
    if(signal?.aborted||!isCurrent()){cancel();return}
    signal?.addEventListener('abort',cancel,{once:true})
    timer=setTimeout(()=>finish(pendingStorageError('等待其他页面确认发送超时，请稍后重试。')),timeoutMs)
    let opening
    try{opening=factory.open('koshop_public_chat_pending_v1',1)}
    catch{finish(pendingStorageError('浏览器无法安全保存发送凭证，请重试。'));return}
    opening.onupgradeneeded=()=>{
      if(settled){try{opening.transaction?.abort()}catch{};return}
      try{if(!opening.result.objectStoreNames.contains('state'))opening.result.createObjectStore('state')}
      catch{finish(pendingStorageError('浏览器无法建立发送凭证存储，请重试。'))}
    }
    opening.onerror=opening.onblocked=()=>finish(pendingStorageError('浏览器无法安全保存发送凭证，请重试。'))
    opening.onsuccess=()=>{
      db=opening.result
      if(settled){try{db.close()}catch{};return}
      try{
        tx=db.transaction('state','readwrite',{durability:'strict'})
        tx.onabort=tx.onerror=()=>finish(pendingStorageError('发送凭证事务异常，请确认上次发送状态后重试。'))
        tx.oncomplete=()=>finish()
        const store=tx.objectStore('state')
        const request=store.get(key)
        request.onsuccess=()=>{
          if(settled)return
          try{
            if(signal?.aborted||!isCurrent())throw abortPendingAllocation()
            const records=readPendingState(request.result,prefix,legacyStorage)
            result=operation(pendingStateStorage(records))
            // The promise resolves only after the readwrite transaction
            // commits, not when the put request merely succeeds.
            const write=store.put({version:1,records:[...records.entries()]},key)
            write.onerror=()=>finish(pendingStorageError('发送凭证无法持久保存，请重试。'))
          }catch(error){
            finish(error?.name==='AbortError'||error?.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE'?error:pendingStorageError('发送凭证无法安全读取或保存，请重试。'))
          }
        }
        request.onerror=()=>finish(pendingStorageError('发送凭证无法读取，请重试。'))
      }catch{finish(pendingStorageError('浏览器无法安全保存发送凭证，请重试。'))}
    }
  })
}
function withPendingRequestMutex(storage,chatId,operation,options={}){
  if(typeof options.indexedDB?.open!=='function')throw pendingStorageError('当前浏览器无法使用安全的发送凭证存储，请检查浏览器设置后重试。')
  return transactPendingState(options.indexedDB,storage,chatId,operation,options)
}
export async function getPendingPublicChatRequestAtomic(storage,chatId,kind,payload,createId,options={}) {
  return withPendingRequestMutex(storage,chatId,state=>getPendingPublicChatRequest(state,chatId,kind,payload,createId,options.now?.()??Date.now()),options)
}
export async function clearPendingPublicChatRequestAtomic(storage,chatId,pending,options={}) {
  const prefix=`koshop_public_chat_pending:${Number(chatId)}:`
  if(typeof pending?.key!=='string'||!pending.key.startsWith(prefix))throw pendingStorageError('发送凭证与当前会话不匹配')
  return withPendingRequestMutex(storage,chatId,state=>clearPendingPublicChatRequest(state,pending),options)
}
export async function listPendingPublicChatRequestsAtomic(storage,chatId,options={}) {
  return withPendingRequestMutex(storage,chatId,state=>listPendingPublicChatRequests(state,chatId,options.now?.()??Date.now(),true),options)
}
