import {bindSellerVerifiedPendingRequests,getSellerPendingTabScope} from './message-request-outcome.mjs'
import {getSellerDocumentTabLease} from './seller-pending-tab-lease.mjs'

function scopeUnavailable(message='无法确认当前卖家发送身份，请稍后重试；本次未发送。') {
 const error=new Error(message)
 error.code='IDEMPOTENCY_SCOPE_UNAVAILABLE'
 return error
}

// An authenticated page captures one live server identity. It cannot silently
// replace that identity after a 409: the previous send may be unresolved.
export function createSellerVerifiedPendingIdentity(isCurrent,fetcher=(...args)=>window.fetch(...args),storage,tabScope,tabLease) {
 // The optional explicit namespace is used by isolated existing tests;
 // production always verifies a live document claim before exposing IDs.
 const lease=tabLease??(tabScope===undefined?getSellerDocumentTabLease(getSellerPendingTabScope):null)
 let owner,ownedClaim,loading,blocked=false
 const current=()=>isCurrent()&&!blocked&&(!lease||lease.current()===ownedClaim)?owner:undefined
 const assertCurrent=()=>{
  if(blocked)throw scopeUnavailable('卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。')
  if(!isCurrent())throw scopeUnavailable('卖家登录状态已变更，请重新打开会话；本次未发送。')
 }
 async function get(){
  assertCurrent()
  const active=current()
  if(active)return active
  if(loading)return loading
  loading=(async()=>{
   try{
    const claim=lease?await lease.ensure():undefined
    assertCurrent()
    if(lease&&lease.current()!==claim)throw scopeUnavailable()
    const response=await fetcher('/api/koshop-seller/messages/pending-scope',{cache:'no-store',signal:AbortSignal.timeout(5000)})
    const data=await response.json()
    assertCurrent()
    if(!response.ok||data?.ok!==true||typeof data.scope!=='string'||!/^[a-f0-9]{64}$/.test(data.scope))throw scopeUnavailable()
    const scope=data.scope
    if(lease&&lease.current()!==claim)throw scopeUnavailable()
    if(owner&&owner.scope!==scope){blocked=true;throw scopeUnavailable('卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。')}
    ownedClaim=claim
    owner={scope,requests:bindSellerVerifiedPendingRequests(scope,()=>isCurrent()&&!blocked&&(!lease||lease.current()===claim),storage,claim?.scope??tabScope,()=>!lease||lease.current()===claim)}
    return owner
   }catch(error){
    if(error?.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE')throw error
    throw scopeUnavailable()
   }
  })()
  try{return await loading}finally{loading=undefined}
 }
 function rejectResponse(response,verifiedOwner){
  if(response?.status===409&&response.headers?.get('x-koshop-seller-pending-scope-changed')==='1'){
    if(owner===verifiedOwner)blocked=true
    return true
  }
  return false
 }
 return {current,get,rejectResponse}
}
