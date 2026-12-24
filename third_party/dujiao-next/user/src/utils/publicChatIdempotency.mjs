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
    && Number.isFinite(Number(record.createdAt))
    && now - Number(record.createdAt) <= MAX_PENDING_AGE_MS)
}

function readStoredRecord(storage, key, now = Date.now()) {
  try {
    const value = JSON.parse(storage.getItem(key) || 'null')
    if (!validPendingRecord(value, now)) return null
    return { key, ...value }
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

export function getPendingPublicChatRequest(storage, chatId, kind, payload, createId, now = Date.now()) {
  const signature = payloadFingerprint(payload)
  const existing = readPendingPublicChatRequest(storage, chatId, kind, payload, now)
  if (existing) {
    // A clock rollback does not prove that the previous send failed. Retain
    // its ID for status reconciliation and do not issue another send yet.
    if (now < Number(existing.createdAt)) {
      const error = new Error('系统时间发生回退，上一条发送尚未确认，请校准时间或等待发送结果后重试。')
      error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
      throw error
    }
    return { key: existing.key, requestId: existing.requestId }
  }

  const key = publicChatPendingKey(chatId, kind, signature)
  const requestId = createId()
  const serialized = JSON.stringify({ requestId, signature, createdAt: now })
  try {
    storage.setItem(key, serialized)
    const persisted = readStoredRecord(storage, key, now)
    if (!persisted || persisted.requestId !== requestId || persisted.signature !== signature) {
      throw new Error('Pending request storage did not persist the new request ID')
    }
  } catch {
    // setItem may fail before writing. Remove only our own partial write;
    // an older or concurrently refreshed record at this key must survive.
    try {
      if (storage.getItem(key) === serialized) storage.removeItem(key)
    } catch {}
    const error = new Error('浏览器无法安全保存发送凭证，请允许本站使用本地存储后重试。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    throw error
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
