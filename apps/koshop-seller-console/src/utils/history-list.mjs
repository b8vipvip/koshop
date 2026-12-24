import { isConversationSnapshotItem } from './conversation-list.mjs'

export function mergeHistoryConversations(existing = [], incoming = []) {
  const byId = new Map()
  for (const item of [...existing, ...incoming]) {
    if (item?.id === undefined || item?.id === null) continue
    byId.set(String(item.id), item)
  }
  return [...byId.values()].sort((a, b) => Number(b.id) - Number(a.id))
}

function exactHistoryId(value,allowZero=false) {
  if(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value))value=Number(value)
  if(!Number.isSafeInteger(value)||value<(allowZero?0:1))return null
  return value
}

/** Preserve the previous page/cursor on malformed results, instead of
 * silently converting a missing or repeating continuation to zero. */
export function validateHistoryPage(data,beforeId=0) {
  if(!data||data.ok!==true||!Array.isArray(data.items)||data.items.length>50)return null
  const pagination=data.pagination
  if(!pagination||typeof pagination.hasMore!=='boolean'||typeof pagination.truncated!=='boolean'
    ||(pagination.truncated&&!pagination.hasMore))return null
  const cursor=exactHistoryId(pagination.nextBeforeId,true)
  const before=exactHistoryId(beforeId,true)
  if(cursor===null||before===null)return null
  if(pagination.hasMore&&(cursor===0||(before>0&&cursor>=before)))return null
  const ids=new Set()
  for(const item of data.items){
    if(!isConversationSnapshotItem(item))return null
    const id=exactHistoryId(item.id)
    if(id===null||ids.has(id)||(before>0&&id>=before)||(pagination.hasMore&&id<cursor))return null
    ids.add(id)
  }
  return {items:data.items,hasMore:pagination.hasMore,truncated:pagination.truncated,nextBeforeId:cursor}
}
