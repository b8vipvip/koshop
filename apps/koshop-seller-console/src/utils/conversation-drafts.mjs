const MAX_CONVERSATION_DRAFTS = 100

export function getConversationDraft(drafts = new Map(), chatId) {
  if (chatId === undefined || chatId === null || String(chatId) === '') return ''
  const value = drafts.get(String(chatId))
  return typeof value === 'string' ? value : ''
}

export function setConversationDraft(drafts = new Map(), chatId, value = '') {
  if (chatId === undefined || chatId === null || String(chatId) === '') return new Map(drafts)
  const key = String(chatId)
  const next = new Map(drafts)
  const content = String(value ?? '')
  if (!content) {
    next.delete(key)
    return next
  }

  // Move the edited draft to the newest position and bound memory use in a long-lived console.
  next.delete(key)
  next.set(key, content)
  while (next.size > MAX_CONVERSATION_DRAFTS) next.delete(next.keys().next().value)
  return next
}


const CONVERSATION_DRAFTS_STORAGE_KEY = 'koshop:seller-conversation-drafts:v1'
const CONVERSATION_DRAFTS_TTL_MS = 7 * 24 * 60 * 60 * 1000

function getDraftStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function conversationDraftStorageKey(scope = 'default') {
  const owner = String(scope || 'default').trim() || 'default'
  return `${CONVERSATION_DRAFTS_STORAGE_KEY}:${encodeURIComponent(owner)}`
}

export function loadConversationDrafts(storage = getDraftStorage(), scope = 'default') {
  try {
    if (scope !== 'default') storage?.removeItem?.(CONVERSATION_DRAFTS_STORAGE_KEY)
    const raw = storage?.getItem(conversationDraftStorageKey(scope))
    if (!raw) return new Map()
    const record = JSON.parse(raw)
    if (!record || typeof record !== 'object' || Array.isArray(record)
      || !Number.isFinite(Number(record.savedAt))
      || Date.now() - Number(record.savedAt) > CONVERSATION_DRAFTS_TTL_MS
      || Date.now() < Number(record.savedAt)
      || !record.drafts || typeof record.drafts !== 'object' || Array.isArray(record.drafts)) return new Map()
    const drafts = new Map(Object.entries(record.drafts)
      .filter(([, value]) => typeof value === 'string' && value.length > 0))
    // Legacy records have no order, so keep their existing enumeration as the fallback.
    if (Array.isArray(record.order)) {
      for (const key of record.order) {
        if (!drafts.has(key)) continue
        const value = drafts.get(key)
        drafts.delete(key)
        drafts.set(key, value)
      }
    }
    return new Map([...drafts].slice(-MAX_CONVERSATION_DRAFTS))
  } catch {
    return new Map()
  }
}

export function persistConversationDrafts(drafts = new Map(), storage = getDraftStorage(), scope = 'default') {
  try {
    const bounded = [...drafts]
      .filter(([, value]) => typeof value === 'string' && value.length > 0)
      .slice(-MAX_CONVERSATION_DRAFTS)
    storage?.setItem(conversationDraftStorageKey(scope), JSON.stringify({
      savedAt: Date.now(),
      drafts: Object.fromEntries(bounded),
      // Object keys for numeric conversation IDs are sorted during enumeration.
      order: bounded.map(([key]) => key),
    }))
    return true
  } catch {
    return false
  }
}
