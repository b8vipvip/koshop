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
  if(!pagination||pagination.pageSize!==50||typeof pagination.hasMore!=='boolean'||typeof pagination.truncated!=='boolean')return null
  const scanned=pagination.scanned
  // PHP scans at most 500 authorized raw IDs. A short filtered page
  // cannot advertise an ordinary continuation before that budget is
  // exhausted: it must either reach true exhaustion or be truncated.
  if(!Number.isSafeInteger(scanned)||scanned<data.items.length||scanned>500
    ||pagination.truncated!==(pagination.hasMore&&scanned===500)
    ||(!pagination.hasMore&&scanned===500)
    ||(pagination.hasMore&&!pagination.truncated&&(data.items.length!==50||scanned<=data.items.length)))return null
  const cursor=exactHistoryId(pagination.nextBeforeId,true)
  const before=exactHistoryId(beforeId,true)
  if(cursor===null||before===null)return null
  if(scanned===0){
    if(cursor!==before||pagination.hasMore)return null
  }else if(cursor===0||(before>0&&cursor>=before))return null
  let previous=before||Infinity
  for(const item of data.items){
    if(!isConversationSnapshotItem(item))return null
    const id=exactHistoryId(item.id)
    if(id===null||id>=previous||id<cursor)return null
    previous=id
  }
  // A normal nonterminal page stopped on an extra matching row; PHP
  // resumes immediately after the last returned row, not the raw scan.
  if(pagination.hasMore&&!pagination.truncated&&cursor!==previous)return null
  return {items:data.items,hasMore:pagination.hasMore,truncated:pagination.truncated,nextBeforeId:cursor}
}
