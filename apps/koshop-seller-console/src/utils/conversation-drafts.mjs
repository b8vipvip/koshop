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

function loadDraftRecord(storage,key) {
  try {
    const raw = storage?.getItem(key)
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

function persistDraftRecord(drafts,storage,key) {
  try {
    if(typeof storage?.setItem!=='function')return false
    const bounded = [...drafts]
      .filter(([, value]) => typeof value === 'string' && value.length > 0)
      .slice(-MAX_CONVERSATION_DRAFTS)
    storage.setItem(key, JSON.stringify({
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



// Legacy username-scoped records remain available to the existing legacy
// reader only. New seller views never adopt or delete them, since a display
// name is not proof of the immutable admin/operator identity that wrote them.
export function loadConversationDrafts(storage=getDraftStorage(),scope='default'){
  try{if(scope!=='default')storage?.removeItem?.(CONVERSATION_DRAFTS_STORAGE_KEY)}catch{}
  return loadDraftRecord(storage,conversationDraftStorageKey(scope))
}
export function persistConversationDrafts(drafts=new Map(),storage=getDraftStorage(),scope='default'){
  return persistDraftRecord(drafts,storage,conversationDraftStorageKey(scope))
}
const VERIFIED_DRAFT_PREFIX='koshop:seller-conversation-drafts:v2:verified:'
export function validVerifiedDraftScope(scope){
  return typeof scope==='string'&&scope.length===64&&/^[a-f0-9]{64}$/.test(scope)
}
export function loadVerifiedConversationDrafts(scope,storage=getDraftStorage()){
  if(!validVerifiedDraftScope(scope))return new Map()
  return loadDraftRecord(storage,VERIFIED_DRAFT_PREFIX+scope)
}
export function persistVerifiedConversationDrafts(drafts,scope,storage=getDraftStorage()){
  if(!validVerifiedDraftScope(scope))return false
  return persistDraftRecord(drafts,storage,VERIFIED_DRAFT_PREFIX+scope)
}
export function hasUnverifiedConversationDrafts(username,storage=getDraftStorage()){
  // Only existence is reported. Never load, render, migrate or erase the
  // old record whose immutable principal cannot be established.
  try{return Boolean(storage?.getItem(CONVERSATION_DRAFTS_STORAGE_KEY)||storage?.getItem(conversationDraftStorageKey(username)))}
  catch{return false}
}
