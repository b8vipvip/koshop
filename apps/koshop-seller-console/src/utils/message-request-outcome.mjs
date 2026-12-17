const memoryRequests = new Map()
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

function requestStorageKey(chatId, action, fingerprint) {
  return `koshop:pending-send:${String(chatId)}:${String(action)}:${fingerprint}`
}

export function getOrCreateIdempotencyKey(chatId, action, payload, storage = getPersistentStorage(), now = Date.now(), makeId = createRequestId) {
  const fingerprint = payloadFingerprint(payload)
  const key = requestStorageKey(chatId, action, fingerprint)
  let record = memoryRequests.get(key)
  try {
    const stored = storage?.getItem(key)
    if (stored) record = JSON.parse(stored)
  } catch {}

  if (record && record.fingerprint === fingerprint
    && typeof record.requestId === 'string'
    && now - Number(record.createdAt) <= REQUEST_TTL_MS
    && now >= Number(record.createdAt)) {
    memoryRequests.set(key, record)
    return record.requestId
  }

  const next = { fingerprint, requestId: makeId(), createdAt: now }
  memoryRequests.set(key, next)
  try {
    storage?.setItem(key, JSON.stringify(next))
  } catch {}
  return next.requestId
}

export function clearIdempotencyKey(chatId, action, payload, requestId, storage = getPersistentStorage()) {
  const fingerprint = payloadFingerprint(payload)
  const key = requestStorageKey(chatId, action, fingerprint)
  let record = memoryRequests.get(key)
  try {
    const stored = storage?.getItem(key)
    if (stored) record = JSON.parse(stored)
  } catch {}

  if (!record || record.requestId !== requestId) return false
  memoryRequests.delete(key)
  try {
    storage?.removeItem(key)
  } catch {}
  return true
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
      if (code >= 500) return true
      if (code >= 200 && code < 300 && !responseParsed) return true
      return false
    }
  }

  return Boolean(errorName && errorName !== 'AbortError')
}

export function uncertainMessageRequestText(action = '发送') {
  return `${action}结果尚未确认。请先刷新并检查当前会话消息记录；如果已出现，请勿重发；确认未出现后再重试。`
}
