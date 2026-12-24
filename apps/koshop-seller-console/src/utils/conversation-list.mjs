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

/** A default live poll is a complete bounded 100-row snapshot. A larger
 * window or broad filter requires the same expanded query that initially
 * produced it, not an incomplete top-100 merge that retains revoked rows.
 * Keep expanded refresh traffic bounded to one start per 10 seconds. */
export function conversationRefreshPlan({background=false,displayLimit=100,tab='reception',filter='online',keyword='',now=0,lastExpandedAt=-Infinity}={}) {
  const limit=Math.max(100,Math.min(500,Number(displayLimit)||100))
  const expanded=limit>100||tab!=='reception'||!['online','all'].includes(filter)||String(keyword).trim()!==''
  if(background&&expanded&&now-lastExpandedAt<10000)return null
  return {pageSize:limit,poll:background&&!expanded,expanded}
}
