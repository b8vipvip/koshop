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

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonNegativeInt = value => Number.isSafeInteger(value) && value >= 0

function exactConversationId(value) {
  const id = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** Shared presentation boundary for live and historical rows. Older
 * compatible responses may omit optional display fields, but a present
 * malformed value must not enter the list or break its rendering. */
export function isConversationSnapshotItem(item) {
  if (!record(item) || !Object.hasOwn(item,'id') || exactConversationId(item.id) === null) return false
  for (const key of ['buyerName','buyerAvatar','avatar','buyerEmail','buyerPhone','lastMessage','lastMessageAt','source']) {
    if (Object.hasOwn(item,key) && typeof item[key] !== 'string') return false
  }
  for (const key of ['unread','isOnline','isStarred','isPinned','hasOrders','hasProduct','lastMessageTruncated']) {
    if (Object.hasOwn(item,key) && typeof item[key] !== 'boolean') return false
  }
  for (const key of ['lastMessageTime','lastMessageId','unreadCount','orderCount']) {
    if (Object.hasOwn(item,key) && !nonNegativeInt(item[key])) return false
  }
  if (Object.hasOwn(item,'status') && !['closed','pending','active'].includes(item.status)) return false
  return true
}

/** The live list replaces its entire authorized window. A nominal 200 must
 * prove that the returned page and metadata correspond to this request,
 * otherwise retain the last verified snapshot and retry the same window. */
export function validateLiveConversationPage(data,plan) {
  const size=plan?.pageSize,poll=plan?.poll
  if (!Number.isSafeInteger(size)||size<100||size>500||typeof poll!=='boolean'||(poll&&size!==100)) return null
  if (!record(data)||data.ok!==true||!Array.isArray(data.items)||data.items.length>size||!record(data.pagination)) return null
  const p=data.pagination
  if (p.page!==1||p.pageSize!==size||!nonNegativeInt(p.total)||!nonNegativeInt(p.availableTotal)||
      !Number.isSafeInteger(p.candidateLimit)||p.candidateLimit<size||p.candidateLimit>500||
      (poll&&p.candidateLimit!==100)||p.availableTotal>p.candidateLimit||typeof p.truncated!=='boolean'||
      data.items.length!==Math.min(size,p.availableTotal)) return null
  // The global total may legitimately change in parallel with a snapshot.
  // Do not enforce total >= availableTotal across independent DB reads.
  const seen=new Set()
  for (const item of data.items) {
    if (!isConversationSnapshotItem(item)) return null
    const id=exactConversationId(item.id)
    if (seen.has(id)) return null
    seen.add(id)
  }
  return {items:data.items,pageSize:size,availableTotal:p.availableTotal,candidateLimit:p.candidateLimit,truncated:p.truncated}
}
