// Match the server's 30-day idempotency ledger retention window.
const MAX_PENDING_AGE_MS = 30 * 24 * 60 * 60 * 1000

export function publicChatPendingKey(chatId, kind) {
  return `koshop_public_chat_pending:${Number(chatId)}:${String(kind)}`
}

export function readPendingPublicChatRequest(storage, chatId, kind) {
  const key = publicChatPendingKey(chatId, kind)
  try {
    const value = JSON.parse(storage.getItem(key) || 'null')
    if (!value || typeof value !== 'object' || typeof value.requestId !== 'string') return null
    return { key, ...value }
  } catch {
    return null
  }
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

export function getPendingPublicChatRequest(storage, chatId, kind, payload, createId, now = Date.now()) {
  const key = publicChatPendingKey(chatId, kind)
  const signature = payloadFingerprint(payload)
  const existing = readPendingPublicChatRequest(storage, chatId, kind)
  if (existing && existing.signature === signature && Number.isFinite(existing.createdAt)
      && now >= existing.createdAt && now - existing.createdAt <= MAX_PENDING_AGE_MS) {
    return { key, requestId: existing.requestId }
  }
  const requestId = createId()
  try {
    storage.setItem(key, JSON.stringify({ requestId, signature, createdAt: now }))
  } catch {
    // The request still gets a unique ID; persistence is best-effort on storage-restricted browsers.
  }
  return { key, requestId }
}

export function clearPendingPublicChatRequest(storage, key) {
  try { storage.removeItem(key) } catch {}
}
