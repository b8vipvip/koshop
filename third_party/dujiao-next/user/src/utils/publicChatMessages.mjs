export function mergePublicChatMessages(existing = [], incoming = []) {
  const byId = new Map()
  for (const message of [...existing, ...incoming]) {
    if (message?.id === undefined || message?.id === null) continue
    byId.set(String(message.id), message)
  }
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id))
}

export function latestPublicChatMessageId(messages = []) {
  return messages.reduce((latest, message) => Math.max(latest, Number(message?.id) || 0), 0)
}

const pageId=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:typeof value==='string'&&/^[1-9][0-9]*$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null
/** Cursor follows validated server page evidence, never the largest locally acknowledged ID. */
export function validatePublicChatPage(data,{mode='latest',limit=50,cursor=0}={}){
  const fail=()=>{throw new Error('消息分页返回异常，请重试')}
  if(!['latest','older','newer'].includes(mode)||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(cursor)||cursor<0||(mode==='older'&&cursor===0))fail()
  if(!data||typeof data!=='object'||Array.isArray(data)||data.ok!==true||!Array.isArray(data.items)||data.items.length>limit)fail()
  const p=data.pagination,ids=data.items.map(item=>item&&typeof item==='object'&&!Array.isArray(item)?pageId(item.id):null)
  if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.hasOlder!=='boolean'||typeof p.hasMore!=='boolean'||ids.some((id,i)=>id===null||(i>0&&id<=ids[i-1])))fail()
  const first=ids[0]??null,last=ids.at(-1)??0
  if((first===null?p.nextBeforeId!==null:pageId(p.nextBeforeId)!==first)||(last===0?p.nextAfterId!==0:pageId(p.nextAfterId)!==last))fail()
  if(mode==='newer'){
    if(p.hasOlder||ids.some(id=>id<=cursor)||(p.hasMore&&ids.length!==limit))fail()
  }else{
    if(p.hasMore||(mode==='older'&&ids.some(id=>id>=cursor))||(p.hasOlder&&ids.length!==limit))fail()
  }
  return {items:data.items,hasOlder:p.hasOlder,hasMore:p.hasMore,nextCursor:mode==='newer'?Math.max(cursor,last):last,nextOlderCursor:first}
}
