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
