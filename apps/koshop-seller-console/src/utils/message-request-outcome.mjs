const memoryRequests = new Map()
const memoryOnlyRequests = new Set()
const terminalCleanupFailures = new WeakMap()
function cleanupFailures(storage) {
  if(!storage || typeof storage!=='object')return undefined
  let failures=terminalCleanupFailures.get(storage)
  if(!failures){failures=new Map();terminalCleanupFailures.set(storage,failures)}
  return failures
}
// Keep uncertain client retries aligned with the server's 30-day idempotency ledger.
const REQUEST_TTL_MS = 30 * 24 * 60 * 60 * 1000

function getPersistentStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]))
}

function payloadFingerprint(payload) {
  const serialized = JSON.stringify(stableValue(payload))
  let hash = 2166136261
  for (let index = 0; index < serialized.length; index++) {
    hash ^= serialized.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

async function strongPayloadFingerprint(payload, parent) {
  try {
    if(parent?.aborted)throw Error('Payload fingerprint cancelled')
    const bytes=new TextEncoder().encode(JSON.stringify(stableValue(payload)))
    // Do not allocate a durable identity for payloads above the BFF's
    // maximum supported JSON budget, or wait indefinitely for WebCrypto.
    if(bytes.byteLength>16*1024*1024||!globalThis.crypto?.subtle)throw new Error('Web Crypto or payload size unsupported')
    const digest=await new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);parent?.removeEventListener('abort',abort)}
      const abort=()=>{cleanup();reject(Error('Payload fingerprint cancelled'))}
      const timer=setTimeout(()=>{cleanup();reject(Error('Payload fingerprint timed out'))},5000)
      parent?.addEventListener('abort',abort,{once:true})
      if(parent?.aborted){abort();return}
      try{Promise.resolve(globalThis.crypto.subtle.digest('SHA-256',bytes)).then(
        value=>{cleanup();resolve(value)},error=>{cleanup();reject(error)}
      )}catch(error){cleanup();reject(error)}
    })
    if(parent?.aborted||!(digest instanceof ArrayBuffer)||digest.byteLength!==32)throw Error('Invalid payload fingerprint')
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
  } catch (cause) {
    const error=new Error('无法可靠确认发送内容身份；本次未发送。')
    error.code='IDEMPOTENCY_STORAGE_UNAVAILABLE'
    error.cause=cause
    throw error
  }
}

function createRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function getSellerPendingTabScope(allowCreate=true) {
  if (typeof window === 'undefined') return 'non-browser'
  let session
  try { session = window.sessionStorage } catch {}
  if (!session || typeof session.getItem !== 'function' || typeof session.setItem !== 'function') {
    const error = new Error('浏览器无法持久保存当前发送会话标识。为避免重复发送，当前未提交消息。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    throw error
  }
  const storageKey = 'koshop:send-tab-scope'
  try {
    let scope = session.getItem(storageKey)
    if (typeof scope === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(scope)) return scope
    if(!allowCreate)return undefined
    scope = createRequestId()
    session.setItem(storageKey, scope)
    if (session.getItem(storageKey) !== scope) throw new Error('Tab scope was not durably persisted')
    return scope
  } catch (cause) {
    const error = new Error('无法持久保存当前发送会话标识。为避免重复发送，当前未提交消息。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    error.cause = cause
    throw error
  }
}

function requestStoragePrefix(chatId, scope, account) {
  if (account && typeof account === 'object') {
    return `koshop:pending-send:v3:${account.stableScope}:${encodeURIComponent(String(chatId))}:${encodeURIComponent(scope)}:`
  }
  if (account !== undefined) {
    return `koshop:pending-send:v2:${encodeURIComponent(account)}:${encodeURIComponent(String(chatId))}:${encodeURIComponent(scope)}:`
  }
  return `koshop:pending-send:${String(chatId)}:${String(scope)}:`
}

function requestStorageKey(chatId, action, fingerprint, scope, account) {
  return `${requestStoragePrefix(chatId, scope, account)}${String(action)}:${fingerprint}`
}

function legacyRequestStorageKey(chatId, action, fingerprint) {
  return `koshop:pending-send:${String(chatId)}:${String(action)}:${fingerprint}`
}

// A username-only v2 record might belong to an earlier incarnation or
// renamed account. Never infer its stable owner. Even a different old name
// with the same chat/tab/action/payload might be the current renamed seller.
function hasUnverifiedSellerNameRecord(storage, chatId, action, fingerprint, scope) {
  const suffix=`:${encodeURIComponent(String(chatId))}:${encodeURIComponent(scope)}:${action}:${fingerprint}`
  const matches=key=>typeof key==='string'&&key.startsWith('koshop:pending-send:v2:')&&key.endsWith(suffix)
  const length=storage.length
  if(!Number.isSafeInteger(length)||length<0||length>50000||typeof storage.key!=='function')
    throw new Error('Unable to verify older pending request ownership')
  for(let i=0;i<length;i++)if(matches(storage.key(i)))return true
  return false
}

// Successful persistent reads are authoritative across browser tabs. Keep an
// in-memory fallback only for keys that could not be persisted (e.g. quota).
function readRequest(key, storage) {
  try {
    if (storage) {
      const stored = storage.getItem(key)
      if (stored !== null) {
        const record = JSON.parse(stored)
        const memory = memoryRequests.get(key)
        // A failed replacement write may leave an older, expired record in
        // storage. In that case retain the newer in-memory request ID.
        if (memoryOnlyRequests.has(key) && memory
          && Number(record?.createdAt) < Number(memory.createdAt)) return memory
        if (memoryRequests.has(key)) memoryRequests.set(key, record)
        memoryOnlyRequests.delete(key)
        return record
      }
      if (!memoryOnlyRequests.has(key)) {
        memoryRequests.delete(key)
        return undefined
      }
    }
  } catch {}
  return memoryRequests.get(key)
}

function forgetRequest(key, storage, requestId) {
  const failures=cleanupFailures(storage)
  try {
    // Verify the persistent record again immediately before deletion. Never
    // delete a replacement record based on a stale in-memory read.
    const before=storage?.getItem(key)
    if(typeof before!=='string'||JSON.parse(before)?.requestId!==requestId)return false
    try{storage.removeItem(key)}catch{}
    const after=storage.getItem(key)
    if(after===null){
      memoryRequests.delete(key);memoryOnlyRequests.delete(key);failures?.delete(key)
      return true
    }
    const retained=JSON.parse(after)
    if(retained?.requestId!==requestId)return false
    failures?.set(key,requestId)
    // Mark a verified terminal response where removal failed but writes still
    // work. Preserve identity; never write a new ID or overwrite a replacement.
    if(storage.getItem(key)===after){
      try{storage.setItem(key,JSON.stringify({...retained,terminalKnown:true}))}catch{}
    }
  } catch {
    failures?.set(key,requestId)
  }
  return false
}

export function getOrCreateIdempotencyKey(chatId, action, payload, storage = getPersistentStorage(), now = Date.now(), makeId = createRequestId, scope = getSellerPendingTabScope(), account, strongFingerprint, priorMediaFingerprint) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    const error = new Error('浏览器无法持久保存发送请求编号。请启用本地存储后重试；为避免重复发送，当前未提交消息。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    throw error
  }

  const weakFingerprint = payloadFingerprint(payload)
  const fingerprint = strongFingerprint??weakFingerprint
  const key = requestStorageKey(chatId, action, fingerprint, scope, account)
  const legacyKey = legacyRequestStorageKey(chatId, action, weakFingerprint)
  let record
  const failures=cleanupFailures(storage)
  try {
    const owned = storage.getItem(key)
    if(owned===null)failures?.delete(key)
    // Older records have no seller identity. Do not claim, query or delete
    // them on behalf of whichever account happens to log in after upgrade.
    if (account !== undefined && owned === null &&
        (storage.getItem(requestStorageKey(chatId, action, weakFingerprint, scope)) !== null ||
         storage.getItem(legacyKey) !== null || (typeof account === 'object' && hasUnverifiedSellerNameRecord(storage,chatId,action,weakFingerprint,scope)) ||
         (strongFingerprint!==undefined && storage.getItem(requestStorageKey(chatId,action,weakFingerprint,scope,account))!==null) ||
         (priorMediaFingerprint!==undefined && (
          storage.getItem(requestStorageKey(chatId,action,priorMediaFingerprint.weak,scope))!==null ||
          storage.getItem(legacyRequestStorageKey(chatId,action,priorMediaFingerprint.weak))!==null ||
          hasUnverifiedSellerNameRecord(storage,chatId,action,priorMediaFingerprint.weak,scope) ||
          storage.getItem(requestStorageKey(chatId,action,priorMediaFingerprint.weak,scope,account))!==null ||
          storage.getItem(requestStorageKey(chatId,action,priorMediaFingerprint.strong,scope,account))!==null
         )))) {
      const error = new Error(strongFingerprint!==undefined?'旧发送请求尚不能核实完整发送内容或所属卖家，请先核实历史消息；本次未发送，不能自动重发。':'旧发送请求未记录所属卖家，请先由原发送者核实历史消息；本次未发送，不能自动重发。')
      error.code = 'IDEMPOTENCY_STATUS_REQUIRED'
      throw error
    }
    const stored = owned ?? (account === undefined ? storage.getItem(legacyKey) : null)
    if (stored !== null) {
      record = JSON.parse(stored)
      if (!record || typeof record !== 'object' || typeof record.requestId !== 'string'
        || !Number.isFinite(Number(record.createdAt))) {
        throw new Error('Pending request record is invalid')
      }
    }
  } catch (cause) {
    if (cause?.code === 'IDEMPOTENCY_STATUS_REQUIRED') throw cause
    const error = new Error('无法读取已保存的发送请求编号。为避免重复发送，请恢复浏览器本地存储后重试。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    error.cause = cause
    throw error
  }

  if (record) {
    if(record.terminalKnown===true||failures?.get(key)===record.requestId||account===undefined&&failures?.get(legacyKey)===record.requestId){
      const error=new Error('上一条发送已收到最终回执，但发送记录未能清理；请核实历史消息，当前未重发。')
      error.code='IDEMPOTENCY_STATUS_REQUIRED'
      throw error
    }
    // A client clock rollback or expiration of the server ledger is not
    // evidence that the old send failed. Keep the exact durable identity
    // for read-only reconciliation; never allocate a replacement implicitly.
    const age = now - Number(record.createdAt)
    if (record.fingerprint !== fingerprint || !Number.isFinite(age) || age < 0 || age >= REQUEST_TTL_MS) {
      const error = new Error(age < 0
        ? '系统时间发生回退，上一条发送尚未确认。请先校准时间并核实消息记录，本次未发送。'
        : '上一条发送身份或确认期限异常，请先核实会话历史及发送状态；本次未发送，不能自动重发。')
      error.code = 'IDEMPOTENCY_STATUS_REQUIRED'
      throw error
    }
    // Migrate an older pending operation without changing its request ID.
    // Keep the legacy entry until committed status clears it so another already
    // open tab can also recover the pre-upgrade request.
    if (storage.getItem(key) === null) {
      try {
        storage.setItem(key, JSON.stringify(record))
        const migrated = JSON.parse(storage.getItem(key) || 'null')
        if (!migrated || migrated.requestId !== record.requestId) throw new Error('Legacy request ID migration failed')
      } catch (cause) {
        const error = new Error('无法恢复已保存的发送请求编号。为避免重复发送，请检查浏览器存储空间后重试。')
        error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
        error.cause = cause
        throw error
      }
    }
    memoryRequests.set(key, record)
    memoryOnlyRequests.delete(key)
    return record.requestId
  }

  const next = { fingerprint, requestId: makeId(), createdAt: now }
  try {
    // Persist before allowing the network request to start. A memory-only key
    // would be lost on reload and could turn an uncertain retry into a duplicate.
    storage.setItem(key, JSON.stringify(next))
    const persisted = JSON.parse(storage.getItem(key) || 'null')
    if (!persisted || persisted.requestId !== next.requestId || persisted.fingerprint !== fingerprint) {
      throw new Error('Pending request ID was not durably persisted')
    }
  } catch (cause) {
    const error = new Error('无法持久保存发送请求编号，消息尚未发送。请检查浏览器存储空间后重试。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    error.cause = cause
    throw error
  }
  memoryRequests.set(key, next)
  memoryOnlyRequests.delete(key)
  return next.requestId
}

export function clearIdempotencyKey(chatId, action, payload, requestId, storage = getPersistentStorage(), scope = getSellerPendingTabScope(), account, strongFingerprint) {
  const weakFingerprint = payloadFingerprint(payload)
  const fingerprint = strongFingerprint??weakFingerprint
  const key = requestStorageKey(chatId, action, fingerprint, scope, account)
  const legacyKey = legacyRequestStorageKey(chatId, action, weakFingerprint)
  const record = readRequest(key, storage)
  const legacyRecord = account === undefined ? readRequest(legacyKey, storage) : undefined
  // A current scoped record with a different ID must not permit a legacy
  // acknowledgement to remove it.
  if(record&&record.requestId!==requestId)return false
  let matched=false,removed=true
  if(record?.requestId===requestId){matched=true;removed=forgetRequest(key,storage,requestId)&&removed}
  if(legacyRecord?.requestId===requestId){matched=true;removed=forgetRequest(legacyKey,storage,requestId)&&removed}
  return matched&&removed
}

export function isUncertainMessageRequest({
  timedOut = false,
  status,
  responseParsed = true,
  errorName = '',
} = {}) {
  if (timedOut) return true

  if (status !== undefined && status !== null && status !== '') {
    const code = Number(status)
    if (Number.isFinite(code)) {
      // A 409 can mean this exact ID is still processing or a
      // conflicting committed attempt exists. It is not proof of rejection.
      if (code === 409 || code >= 500) return true
      if (code >= 200 && code < 300 && !responseParsed) return true
      return false
    }
  }

  return Boolean(errorName && errorName !== 'AbortError')
}

export function uncertainMessageRequestText(action = '发送') {
  return `${action}结果尚未确认。请先刷新并检查当前会话消息记录；如果已出现，请勿重发；确认未出现后再重试。`
}

export function listPendingIdempotencyKeys(chatId, storage = getPersistentStorage(), now = Date.now(), scope = getSellerPendingTabScope(), account) {
  const prefix = requestStoragePrefix(chatId, scope, account)
  const legacyPrefix = `koshop:pending-send:${String(chatId)}:`
  const records = new Map()
  const add = (key, record) => {
    const scoped = key.startsWith(prefix)
    const legacy = account === undefined && key.startsWith(legacyPrefix) && !scoped
    if ((!scoped && !legacy) || !record || typeof record !== 'object') return
    const rest = key.slice(scoped ? prefix.length : legacyPrefix.length)
    const action = rest.split(':')[0]
    if (!['text', 'media', 'card'].includes(action)) return
    if (typeof record.requestId !== 'string' || !record.requestId
      || !Number.isFinite(Number(record.createdAt))) return
    // Even if old/future-dated, the record is eligible for status lookup;
    // only a verified receipt may clear it (no replay outside the window).
    records.set(record.requestId, { action, requestId: record.requestId, fingerprint: record.fingerprint })
  }

  const keys = new Set()
  try {
    if (storage) {
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index)
        if (key && (key.startsWith(prefix) || (account === undefined && key.startsWith(legacyPrefix)))) keys.add(key)
      }
    }
  } catch {}
  for (const key of memoryRequests.keys()) {
    if (key.startsWith(prefix) || (account === undefined && key.startsWith(legacyPrefix))) keys.add(key)
  }
  for (const key of keys) add(key, readRequest(key, storage))
  return Array.from(records.values())
}

export function clearIdempotencyKeyByRequestId(chatId, action, requestId, storage = getPersistentStorage(), scope = getSellerPendingTabScope(), account) {
  const prefix = `${requestStoragePrefix(chatId, scope, account)}${String(action)}:`
  const legacyPrefix = `koshop:pending-send:${String(chatId)}:${String(action)}:`
  let matched = false,removed = true
  const keys = new Set()
  try {
    if (storage) {
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index)
        if (key && (key.startsWith(prefix) || (account === undefined && key.startsWith(legacyPrefix)))) keys.add(key)
      }
    }
  } catch {}
  for (const key of memoryRequests.keys()) {
    if (key.startsWith(prefix) || (account === undefined && key.startsWith(legacyPrefix))) keys.add(key)
  }
  for (const key of keys) {
    if (readRequest(key, storage)?.requestId === requestId) {
      matched=true
      removed=forgetRequest(key,storage,requestId)&&removed
    }
  }
  return matched&&removed
}


// Bind all pending-state operations to the authenticated page's exact seller
// name. Capture it once, rather than consulting the newly logged-in seller
// from a delayed acknowledgement. Session generations guard new dispatches;
// persistence is stable across a legitimate logout/re-login of the same seller.
function bindPendingRequests(account, valid, isCurrent, storage, tabScope, stableTab = false, canClear = () => true) {
  let capturedTab=tabScope
  function activeTab() {
    if(!stableTab || tabScope!==undefined)return tabScope
    const current=getSellerPendingTabScope()
    if(capturedTab===undefined)capturedTab=current
    if(capturedTab!==current){
      const error=new Error('浏览器发送会话标识已变更，上一条发送尚未确认；本次未发送。')
      error.code='IDEMPOTENCY_STORAGE_UNAVAILABLE'
      throw error
    }
    return capturedTab
  }
  const acknowledgementTab=()=>stableTab?(capturedTab??activeTab()):tabScope
  function assertCurrent() {
    if (!valid || !isCurrent()) {
      const error = new Error('卖家登录状态已变更，当前未提交消息。请重新打开会话。')
      error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
      throw error
    }
  }
  return {
    getOrCreateIdempotencyKey(chatId, action, payload, now, makeId, isOperationCurrent, parentSignal) {
      assertCurrent()
      if(!stableTab)return getOrCreateIdempotencyKey(chatId, action, payload, storage, now, makeId, activeTab(), account)
      const tab=activeTab()
      // Metadata-only upload records cannot prove which bytes were sent.
      // Check their older key forms without adopting them under the new
      // content-bound media identity.
      const previous=action==='media'&&payload&&typeof payload==='object'&&typeof payload.sourceFileHash==='string'
        ? Object.fromEntries(Object.entries(payload).filter(([key])=>key!=='sourceFileHash'))
        : undefined
      const legacy=previous?strongPayloadFingerprint(previous,parentSignal).then(strong=>({strong,weak:payloadFingerprint(previous)})):Promise.resolve(undefined)
      return Promise.all([strongPayloadFingerprint(payload,parentSignal),legacy]).then(([fingerprint,priorMediaFingerprint])=>{
        assertCurrent()
        if(isOperationCurrent && !isOperationCurrent()){
          const error=new Error('发送准备已取消，本次未提交消息。')
          error.code='IDEMPOTENCY_STORAGE_UNAVAILABLE'
          throw error
        }
        if(activeTab()!==tab)throw new Error('Tab scope changed while hashing')
        return getOrCreateIdempotencyKey(chatId,action,payload,storage,now,makeId,tab,account,fingerprint,priorMediaFingerprint)
      })
    },
    clearIdempotencyKey(chatId, action, payload, requestId) {
      if(!valid||!canClear())return false
      // A direct acknowledgement must match both the exact ID and strong
      // payload fingerprint. Known old weak records are cleared only via
      // exact status receipts. A hash/read failure preserves the old fence.
      if(stableTab) {
        const tab=acknowledgementTab()
        return strongPayloadFingerprint(payload).then(fingerprint=>canClear()&&clearIdempotencyKey(chatId,action,payload,requestId,storage,tab,account,fingerprint)).catch(()=>false)
      }
      return clearIdempotencyKey(chatId, action, payload, requestId, storage, acknowledgementTab(), account)
    },
    listPendingIdempotencyKeys(chatId, now) {
      if (!valid || !isCurrent()) return []
      return listPendingIdempotencyKeys(chatId, storage, now, activeTab(), account)
    },
    clearIdempotencyKeyByRequestId(chatId, action, requestId) {
      return valid && canClear() && clearIdempotencyKeyByRequestId(chatId, action, requestId, storage, acknowledgementTab(), account)
    },
  }
}


export function bindSellerPendingRequests(account, isCurrent, storage, tabScope) {
  return bindPendingRequests(account,typeof account==='string'&&account.length>0&&account.trim()===account,isCurrent,storage,tabScope)
}
export function bindSellerVerifiedPendingRequests(stableScope, isCurrent, storage, tabScope, canClear) {
  const valid=typeof stableScope==='string'&&/^[a-f0-9]{64}$/.test(stableScope)
  return bindPendingRequests({stableScope},valid,isCurrent,storage,tabScope,true,canClear)
}


// Keep terminal cleanup warnings independent of generic/archived send status.
// Bound per-view state, and clear only the exact recovered identity.
export function recordSellerCleanupResult(state, requestId, cleared) {
  if(typeof requestId!=='string'||!requestId)return
  if(cleared===true){state.ids.delete(requestId);return}
  if(state.ids.size<256||state.ids.has(requestId))state.ids.add(requestId)
  else state.overflow=true
}
