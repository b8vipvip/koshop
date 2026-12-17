const MAX_CONVERSATION_DRAFTS = 100

export function getConversationDraft(drafts = {}, chatId) {
  if (chatId === undefined || chatId === null || String(chatId) === '') return ''
  const value = drafts[String(chatId)]
  return typeof value === 'string' ? value : ''
}

export function setConversationDraft(drafts = {}, chatId, value = '') {
  if (chatId === undefined || chatId === null || String(chatId) === '') return { ...drafts }
  const key = String(chatId)
  const next = { ...drafts }
  const content = String(value ?? '')
  if (!content) {
    delete next[key]
    return next
  }

  // Move the edited draft to the newest position and bound memory use in a long-lived console.
  delete next[key]
  next[key] = content
  const keys = Object.keys(next)
  while (keys.length > MAX_CONVERSATION_DRAFTS) {
    delete next[keys.shift()]
  }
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
    if (!raw) return {}
    const record = JSON.parse(raw)
    if (!record || typeof record !== 'object' || Array.isArray(record)
      || !Number.isFinite(Number(record.savedAt))
      || Date.now() - Number(record.savedAt) > CONVERSATION_DRAFTS_TTL_MS
      || Date.now() < Number(record.savedAt)
      || !record.drafts || typeof record.drafts !== 'object' || Array.isArray(record.drafts)) return {}
    const entries = Object.entries(record.drafts).filter(([, value]) => typeof value === 'string')
    return entries.slice(-MAX_CONVERSATION_DRAFTS).reduce((drafts, [chatId, value]) => {
      if (value) drafts[String(chatId)] = value
      return drafts
    }, {})
  } catch {
    return {}
  }
}

export function persistConversationDrafts(drafts = {}, storage = getDraftStorage(), scope = 'default') {
  try {
    const bounded = Object.entries(drafts)
      .filter(([, value]) => typeof value === 'string' && value.length > 0)
      .slice(-MAX_CONVERSATION_DRAFTS)
    storage?.setItem(conversationDraftStorageKey(scope), JSON.stringify({ savedAt: Date.now(), drafts: Object.fromEntries(bounded) }))
    return true
  } catch {
    return false
  }
}
