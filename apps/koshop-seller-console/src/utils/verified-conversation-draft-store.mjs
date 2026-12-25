import {validVerifiedDraftScope} from './conversation-drafts.mjs'

const DB='koshop_seller_verified_drafts_v3', STORE='state', MAX_DRAFTS=100, TTL_MS=7*24*60*60*1000
const v2Prefix='koshop:seller-conversation-drafts:v2:verified:'
const error=()=>Object.assign(Error('无法安全保存卖家草稿，请检查浏览器存储后重试。'),{code:'DRAFT_STORAGE_UNAVAILABLE'})
const cancelled=()=>Object.assign(Error('卖家草稿身份已变更'),{name:'AbortError'})
function legacyStorage(){try{return globalThis.localStorage}catch{return null}}
const validChatId=id=>typeof id==='string'&&id.length>0&&id.length<=128
const validTime=value=>Number.isSafeInteger(value)&&value>0
function importVerifiedV2(scope,storage,now){
  // Only the already verified v2 key can seed v3. Never read the username
  // or global legacy keys. The authoritative row (even empty) is the
  // migration marker; v2 remains a read-only shadow thereafter.
  if(typeof storage?.getItem!=='function')throw error()
  const key=v2Prefix+scope,raw=storage.getItem(key)
  if(storage.getItem(key)!==raw)throw error()
  if(raw===null)return []
  const old=JSON.parse(raw)
  if(!old||!validTime(old.savedAt)||old.savedAt>now||!old.drafts||typeof old.drafts!=='object'||Array.isArray(old.drafts))throw error()
  if(now-old.savedAt>TTL_MS)return []
  const entries=Object.entries(old.drafts)
  if(entries.length>MAX_DRAFTS||entries.some(([id,value])=>!validChatId(id)||typeof value!=='string'||!value))throw error()
  const map=new Map(entries)
  if(old.order!==undefined){
    if(!Array.isArray(old.order)||old.order.some(id=>typeof id!=='string'))throw error()
    for(const id of old.order){if(map.has(id)){const value=map.get(id);map.delete(id);map.set(id,value)}}
  }
  return [...map].map(([id,content])=>[id,content,old.savedAt])
}
function readState(record,scope,storage,now){
  const rows=record===undefined?importVerifiedV2(scope,storage,now):record?.version===1?record.rows:null
  if(!Array.isArray(rows)||rows.length>MAX_DRAFTS)throw error()
  const seen=new Set(),map=new Map()
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==3||!validChatId(row[0])||seen.has(row[0])||
       typeof row[1]!=='string'||!row[1]||!validTime(row[2])||row[2]>now)throw error()
    seen.add(row[0])
    if(now-row[2]<=TTL_MS)map.set(row[0],{content:row[1],savedAt:row[2]})
  }
  return map
}

// IDB readwrite transactions, not a cached localStorage map, serialize each
// conversation edit against the latest same-scope row across renderer processes.
function transact(scope,mutate,options={}){
  const {indexedDB=globalThis.indexedDB,storage=legacyStorage(),signal,isCurrent=()=>true,now=()=>Date.now()}=options
  if(!validVerifiedDraftScope(scope)||typeof indexedDB?.open!=='function')return Promise.reject(error())
  return new Promise((resolve,reject)=>{
    let db,tx,result,settled=false,timer
    const active=()=>!signal?.aborted&&isCurrent()
    const finish=err=>{
      if(settled)return
      settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel)
      if(err){try{tx?.abort()}catch{}}
      try{db?.close()}catch{}
      if(err)reject(err);else resolve(result)
    }
    const cancel=()=>finish(cancelled())
    if(!active()){cancel();return}
    signal?.addEventListener('abort',cancel,{once:true})
    timer=setTimeout(()=>finish(error()),5000)
    let opening
    try{opening=indexedDB.open(DB,1)}catch{finish(error());return}
    opening.onupgradeneeded=()=>{
      if(settled){try{opening.transaction?.abort()}catch{};return}
      try{if(!opening.result.objectStoreNames.contains(STORE))opening.result.createObjectStore(STORE)}catch{finish(error())}
    }
    opening.onerror=opening.onblocked=()=>finish(error())
    opening.onsuccess=()=>{
      db=opening.result
      if(settled){try{db.close()}catch{};return}
      try{
        if(!active()){cancel();return}
        tx=db.transaction(STORE,'readwrite',{durability:'strict'})
        tx.onabort=tx.onerror=()=>finish(error())
        tx.oncomplete=()=>finish()
        const store=tx.objectStore(STORE),request=store.get(scope)
        request.onerror=()=>finish(error())
        request.onsuccess=()=>{
          if(settled)return
          try{
            if(!active())throw cancelled()
            const timestamp=now()
            if(!validTime(timestamp))throw error()
            const map=readState(request.result,scope,storage,timestamp)
            mutate(map,timestamp)
            if(!active())throw cancelled()
            const rows=[...map].map(([id,value])=>[id,value.content,value.savedAt])
            result=new Map(rows.map(([id,content])=>[id,content]))
            const write=store.put({version:1,rows},scope)
            write.onerror=()=>finish(error())
          }catch(e){finish(e?.name==='AbortError'||e?.code==='DRAFT_CONFLICT'?e:error())}
        }
      }catch{finish(error())}
    }
  })
}
export function loadVerifiedDraftsAtomic(scope,options){
  return transact(scope,()=>{},options)
}
export function editVerifiedDraftAtomic(scope,chatId,value,options){
  const id=typeof chatId==='number'&&Number.isSafeInteger(chatId)?String(chatId):chatId
  const expected=options?.expectedContent
  if(!validChatId(id)||typeof value!=='string'||expected!==undefined&&typeof expected!=='string')return Promise.reject(error())
  return transact(scope,(map,now)=>{
    const current=map.get(id)?.content??''
    if(expected!==undefined&&current!==expected&&current!==value){
      // The stored text and new text are intentionally not placed in the
      // exception message/logs; the exact verified view can present the
      // saved text for an explicit conflict resolution decision.
      throw Object.assign(Error('另一标签页已经修改此会话草稿，请核对后选择。'),{code:'DRAFT_CONFLICT',savedContent:current})
    }
    map.delete(id)
    if(value)map.set(id,{content:value,savedAt:now})
    while(map.size>MAX_DRAFTS)map.delete(map.keys().next().value)
  },options)
}
