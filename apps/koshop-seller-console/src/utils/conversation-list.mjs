export function mergeConversationItems(existing = [], fresh = []) {
  const byId = new Map()
  for (const item of existing) {
    if (item?.id !== undefined && item?.id !== null) byId.set(String(item.id), item)
  }
  for (const item of fresh) {
    if (item?.id !== undefined && item?.id !== null) byId.set(String(item.id), item)
  }
  return [...byId.values()].sort((a, b) => {
    const pinOrder = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned))
    if (pinOrder) return pinOrder
    const activityOrder = Number(b.lastMessageTime || 0) - Number(a.lastMessageTime || 0)
    if (activityOrder) return activityOrder
    const messageOrder = Number(b.lastMessageId || 0) - Number(a.lastMessageId || 0)
    if (messageOrder) return messageOrder
    return Number(b.id || 0) - Number(a.id || 0)
  })
}

export function canLoadMoreConversations({ availableTotal = 0, displayLimit = 0, truncated = false, candidateLimit = 0 } = {}) {
  return Number(availableTotal) > Number(displayLimit)
    || (Boolean(truncated) && Number(candidateLimit) < 500)
}

export function isConversationScanLimited({ availableTotal = 0, displayLimit = 0, truncated = false, candidateLimit = 0 } = {}) {
  return Boolean(truncated)
    && Number(candidateLimit) >= 500
    && Number(availableTotal) <= Number(displayLimit)
}
