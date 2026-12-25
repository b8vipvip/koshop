const scopePattern=/^[0-9a-f]{64}$/
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const fingerprintPattern=/^[0-9a-f]{64}$/
export const validAffiliateWithdrawScope=value=>typeof value==='string'&&scopePattern.test(value)
function storageKey(scope){
  if(!validAffiliateWithdrawScope(scope))throw Object.assign(new Error('Invalid withdrawal scope'),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  return 'koshop_affiliate_withdraw_pending:'+scope
}
function unavailable(){
  return Object.assign(new Error('Withdrawal identity unavailable'),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
}
export function canonicalAffiliateWithdrawAmount(raw){
  const value=String(raw??'').trim()
  if(!/^\d+(?:\.\d{1,2})?$/.test(value))return null
  let [whole,fraction='']=value.split('.')
  whole=whole.replace(/^0+(?=\d)/,'')
  fraction=fraction.padEnd(2,'0')
  if(whole.length>18||(whole==='0'&&fraction==='00'))return null
  return whole+'.'+fraction
}
function readLegacyAffiliateWithdrawPending(storage,scope){
  const key=storageKey(scope)
  let raw
  try{raw=storage.getItem(key)}catch{throw unavailable()}
  if(raw===null)return null
  try{
    const row=JSON.parse(raw)
    if(!row||typeof row!=='object'||Array.isArray(row)||typeof row.requestId!=='string'||!idPattern.test(row.requestId)||typeof row.fingerprint!=='string'||!fingerprintPattern.test(row.fingerprint))throw unavailable()
    return {requestId:row.requestId,fingerprint:row.fingerprint}
  }catch{throw unavailable()}
}
async function fingerprint(cryptoApi,payload){
  if(!cryptoApi?.subtle?.digest)throw unavailable()
  const amount=canonicalAffiliateWithdrawAmount(payload.amount)
  const channel=String(payload.channel??'').trim(),account=String(payload.account??'').trim()
  if(!amount||!channel||!account)throw unavailable()
  const bytes=new TextEncoder().encode(JSON.stringify([amount,channel,account]))
  const hash=await cryptoApi.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}
export function affiliateWithdrawReceiptMatches(receipt,requestId){
  return Boolean(receipt&&receipt.request_id===requestId&&receipt.abandoned!==true&&Number.isSafeInteger(receipt.id)&&receipt.id>0)
}


// A durable nonfinancial fence has a distinct exact terminal proof.
// A null, malformed, or merely unsuccessful response cannot release it.
export function affiliateWithdrawAbandonReceiptMatches(receipt,requestId){
  return Boolean(receipt&&receipt.request_id===requestId&&receipt.id===0&&receipt.abandoned===true&&receipt.status==='abandoned_before_submit')
}

// The old localStorage + WebLock implementation is retired. Chromium
// may retain a cross-renderer localStorage snapshot after lock acquisition.
// New claims and exact receipt cleanup must share a committed IDB transaction.
const WITHDRAW_DB='koshop_affiliate_withdraw_pending_v2'
function validPending(row){
  return row===null||Boolean(row&&typeof row==='object'&&!Array.isArray(row)&&typeof row.requestId==='string'&&idPattern.test(row.requestId)&&typeof row.fingerprint==='string'&&fingerprintPattern.test(row.fingerprint))
}
const samePending=(a,b)=>a===null?b===null:b!==null&&a.requestId===b.requestId&&a.fingerprint===b.fingerprint
function readAtomicState(record,storage,scope){
  // The v1 key is migration-only. Never erase it or restore a completed
  // intent from it. A detected legacy mutation means an older writer
  // may still be active: stop, rather than guess which intent is current.
  const legacy=readLegacyAffiliateWithdrawPending(storage,scope)
  const markerKey='koshop_affiliate_withdraw_v2_initialized:'+scope
  const marker=storage.getItem(markerKey)
  // A surviving marker plus missing authoritative state is storage loss,
  // not permission to mint another financial ID. Write this fail-closed
  // marker before first initialization, even if the IDB write later fails.
  if(marker!==null&&marker!=='1'||record===undefined&&marker!==null)throw unavailable()
  if(record!==undefined&&(!record||record.version!==1||!validPending(record.pending)||!validPending(record.legacy)||!samePending(record.legacy,legacy)))throw unavailable()
  if(marker===null){
    storage.setItem(markerKey,'1')
    if(storage.getItem(markerKey)!=='1')throw unavailable()
  }
  return record===undefined?{version:1,pending:legacy,legacy}:{version:1,pending:record.pending,legacy:record.legacy}
}
function transactAffiliateWithdraw(storage,scope,operation,{indexedDB=globalThis.indexedDB,isCurrent=()=>true,signal}={}){
  const key=storageKey(scope)
  if(typeof indexedDB?.open!=='function'||typeof storage?.getItem!=='function'||typeof storage?.setItem!=='function')return Promise.reject(unavailable())
  return new Promise((resolve,reject)=>{
    let db,tx,result,timer,settled=false
    const active=()=>!signal?.aborted&&isCurrent()
    const finish=error=>{
      if(settled)return
      settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel)
      if(error){try{tx?.abort()}catch{}}
      try{db?.close()}catch{}
      if(error)reject(error);else resolve(result)
    }
    const cancel=()=>finish(new DOMException('Withdrawal scope changed','AbortError'))
    if(!active()){cancel();return}
    signal?.addEventListener('abort',cancel,{once:true})
    timer=setTimeout(()=>finish(unavailable()),5000)
    let opening
    try{opening=indexedDB.open(WITHDRAW_DB,1)}catch{finish(unavailable());return}
    opening.onupgradeneeded=()=>{
      if(settled){try{opening.transaction?.abort()}catch{};return}
      try{if(!opening.result.objectStoreNames.contains('state'))opening.result.createObjectStore('state')}catch{finish(unavailable())}
    }
    opening.onerror=opening.onblocked=()=>finish(unavailable())
    opening.onsuccess=()=>{
      db=opening.result
      if(settled){try{db.close()}catch{};return}
      try{
        if(!active()){cancel();return}
        tx=db.transaction('state','readwrite',{durability:'strict'})
        tx.onerror=tx.onabort=()=>finish(unavailable())
        tx.oncomplete=()=>finish()
        const store=tx.objectStore('state'),read=store.get(key)
        read.onerror=()=>finish(unavailable())
        read.onsuccess=()=>{
          if(settled)return
          try{
            if(!active()){cancel();return}
            const state=readAtomicState(read.result,storage,scope)
            result=operation(state)
            if(!active()){cancel();return}
            const write=store.put(state,key)
            write.onerror=()=>finish(unavailable())
          }catch(error){
            finish(['WITHDRAW_PENDING_MISMATCH','WITHDRAW_PENDING_CHANGED'].includes(error?.code)||error?.name==='AbortError'?error:unavailable())
          }
        }
      }catch{finish(unavailable())}
    }
  })
}
export function readAffiliateWithdrawPendingAtomic(storage,scope,options){
  return transactAffiliateWithdraw(storage,scope,state=>state.pending,options)
}
export async function claimAffiliateWithdrawIdentityAtomic(storage,cryptoApi,scope,payload,options={}){
  if(options.signal?.aborted||options.isCurrent&&!options.isCurrent())throw new DOMException('Withdrawal scope changed','AbortError')
  const digest=await fingerprint(cryptoApi,payload)
  if(typeof cryptoApi?.randomUUID!=='function')throw unavailable()
  return transactAffiliateWithdraw(storage,scope,state=>{
    // A click that intended to retry the previously read request must
    // never allocate its replacement if a different tab confirmed it.
    if(Object.hasOwn(options,'expectedRequestId')&&(state.pending?.requestId??null)!==options.expectedRequestId)
      throw Object.assign(new Error('Pending withdrawal changed'),{code:'WITHDRAW_PENDING_CHANGED'})
    if(state.pending){
      if(state.pending.fingerprint!==digest)throw Object.assign(new Error('Different pending withdrawal'),{code:'WITHDRAW_PENDING_MISMATCH'})
      return state.pending
    }
    const requestId=cryptoApi.randomUUID()
    if(!idPattern.test(requestId))throw unavailable()
    state.pending={requestId,fingerprint:digest}
    return state.pending
  },options)
}
export function completeAffiliateWithdrawIdentityAtomic(storage,scope,requestId,options){
  if(typeof requestId!=='string'||!idPattern.test(requestId))return Promise.reject(unavailable())
  return transactAffiliateWithdraw(storage,scope,state=>{
    if(state.pending?.requestId!==requestId)return false
    state.pending=null
    return true
  },options)
}
