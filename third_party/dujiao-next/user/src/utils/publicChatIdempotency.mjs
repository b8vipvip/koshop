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
export function listPendingPublicChatRequests(storage, chatId, now = Date.now()) {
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
    for (const { key, raw } of expiredKeys) {
      if (storage.getItem(key) === raw) storage.removeItem(key)
    }
  } catch {}
  return records.sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
}

export function readPendingPublicChatRequest(storage, chatId, kind, payload, now = Date.now()) {
  if (payload !== undefined) {
    const signature = payloadFingerprint(payload)
    const keyed = readStoredRecord(storage, publicChatPendingKey(chatId, kind, signature), now)
    if (keyed && keyed.signature === signature) return keyed
    // Compatibility with the legacy one-record-per-kind key.
    const legacy = readStoredRecord(storage, publicChatPendingKey(chatId, kind), now)
    if (legacy && legacy.signature === signature) return legacy
    return null
  }
  return listPendingPublicChatRequests(storage, chatId, now)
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
  if (!recognized || (!legacy && value.signature !== signature)) {
    throw pendingStorageError('上一次发送凭证格式异常，请勿重复发送。')
  }
  return { raw, record: value.signature === signature && validPendingRecord(value, now) ? { ...value, key } : null }
}

export function getPendingPublicChatRequest(storage, chatId, kind, payload, createId, now = Date.now()) {
  const signature = payloadFingerprint(payload)
  const key = publicChatPendingKey(chatId, kind, signature)
  const legacyKey = publicChatPendingKey(chatId, kind)
  const keyed = readPendingForSend(storage, key, signature, false, now)
  const legacy = keyed.record ? null : readPendingForSend(storage, legacyKey, signature, true, now)
  const existing = keyed.record || legacy?.record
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
    if (storage.getItem(key) !== keyed.raw || storage.getItem(legacyKey) !== legacy.raw) {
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
