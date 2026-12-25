// A sessionStorage namespace is copied by duplicate/opened browser documents.
// Hold a live document lease before using its pending request IDs. Do not
// assign a fresh namespace when an original live owner is detected.
function unavailable(message='无法确认浏览器发送标签页身份，本次未发送。'){
 const error=new Error(message);error.code='IDEMPOTENCY_SCOPE_UNAVAILABLE';return error
}
export function createSellerPendingTabLease(readScope,locks,timeoutMs=3000){
 let captured,owner=null,inflight=null
 let epoch=0
 const scopeNow=()=>{try{return readScope(captured===undefined)}catch{return undefined}}
 const current=()=>owner&&scopeNow()===owner.claim.scope?owner.claim:undefined
 function ensure(){
  const scope=scopeNow()
  if(typeof scope!=='string'||!scope)return Promise.reject(unavailable())
  if(captured!==undefined&&captured!==scope)return Promise.reject(unavailable('浏览器发送标签页标识已变更，请核实旧消息；本次未发送。'))
  captured=scope
  if(owner)return Promise.resolve(owner.claim)
  if(inflight)return inflight.promise
  if(typeof locks?.request!=='function')return Promise.reject(unavailable('浏览器无法独立核实发送标签页，请使用支持该功能的浏览器；本次未发送。'))
  const ticket={epoch:++epoch}
  const promise=new Promise((resolve,reject)=>{ticket.resolve=resolve;ticket.reject=reject})
  ticket.promise=promise;inflight=ticket
  const settleFailure=error=>{
   if(inflight!==ticket)return
   inflight=null;clearTimeout(ticket.timer);ticket.reject(error)
  }
  ticket.timer=setTimeout(()=>settleFailure(unavailable('核实浏览器发送标签页超时，本次未发送。')),timeoutMs)
  try{
   Promise.resolve(locks.request('koshop:pending-send-tab:'+scope,{mode:'exclusive',ifAvailable:true},lock=>{
    if(inflight!==ticket||ticket.epoch!==epoch)return
    if(!lock){settleFailure(unavailable('此发送标签页身份正由另一个页面使用，请关闭复制的标签页或返回原页面；本次未发送。'));return}
    if(scopeNow()!==scope){settleFailure(unavailable('浏览器发送标签页标识已变更，本次未发送。'));return}
    inflight=null;clearTimeout(ticket.timer)
    return new Promise(release=>{
     const claim=Object.freeze({scope,epoch:ticket.epoch})
     owner={claim,release,ticket}
     ticket.resolve(claim)
    })
   })).catch(()=>{
    if(inflight===ticket)settleFailure(unavailable())
    else if(owner?.ticket===ticket)owner=null
   })
  }catch{settleFailure(unavailable())}
  return promise
 }
 function release(){
  epoch++
  if(inflight){const ticket=inflight;inflight=null;clearTimeout(ticket.timer);ticket.reject(unavailable('发送页面已关闭或切换；本次未发送。'))}
  if(owner){const previous=owner;owner=null;previous.release()}
 }
 return {current,ensure,release}
}

let documentLease
export function getSellerDocumentTabLease(readScope) {
 if(!documentLease){
  let locks
  try{locks=globalThis.navigator?.locks}catch{}
  documentLease=createSellerPendingTabLease(readScope,locks)
  // BFCache can retain the module and old callbacks. Release while hidden by
  // navigation, and obtain a new claim before any restored page operation.
  globalThis.window?.addEventListener?.('pagehide',()=>documentLease.release())
 }
 return documentLease
}
