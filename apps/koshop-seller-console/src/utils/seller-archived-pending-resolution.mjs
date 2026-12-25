import {isCommittedSellerMessage} from './seller-send-ack.mjs'
const maxNativeId='9223372036854775807'
const validId=id=>typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&(id.length<19||id<=maxNativeId)
const validRequest=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(id)
const validAction=action=>['text','card','media'].includes(action)
const validScope=scope=>typeof scope==='string'&&/^[a-f0-9]{64}$/.test(scope)

// Archived is server-side durable evidence, but a missing/invalid native
// message pointer cannot identify a currently owned conversation message.
export function captureSellerArchivedCandidate(record,data,scope) {
 if(data?.ok!==true||data.status!=='archived'||!validId(data.messageId)||!validRequest(record?.requestId)||!validAction(record?.action)||!validScope(scope))return null
 return {requestId:record.requestId,action:record.action,messageId:data.messageId,scope}
}
export function sameSellerArchivedCandidate(a,b) {
 return Boolean(a&&b&&a.requestId===b.requestId&&a.action===b.action&&a.messageId===b.messageId&&a.scope===b.scope)
}

export function rememberSellerArchivedCandidate(candidates,candidate,limit=20) {
 if(!candidate)return false
 if(!candidates.has(candidate.requestId)&&candidates.size>=limit)return false
 candidates.set(candidate.requestId,candidate)
 return true
}

// Existing authorization-filtered messages page: ask for exactly one
// message after ID-1. Native integer cursor is computed without JS rounding.
export function sellerArchivedPreviewQuery(candidate) {
 if(!validId(candidate?.messageId))return null
 return new URLSearchParams({after_id:(BigInt(candidate.messageId)-1n).toString(),limit:'1'})
}
export function sellerArchivedPreviewMessage(candidate,data) {
 if(data?.ok!==true||!Array.isArray(data.items)||data.items.length!==1)return null
 const item=data.items[0]
 if(!isCommittedSellerMessage(item,candidate?.action)||String(item.id)!==candidate?.messageId)return null
 return item
}

// Deliberately read-only server check plus exact local retirement. The user
// must explicitly attest reviewing the old message. A cancellation, stale
// owner, not_found, invalid/missing/moved message pointer, or unavailable
// dependency does not release the original request. No send callback exists.
export async function releaseSellerArchivedPending({candidate,ownerScope,isCurrent,hasPending,confirmReviewed,readStatus,clearExact}) {
 if(!sameSellerArchivedCandidate(candidate,captureSellerArchivedCandidate(candidate,{ok:true,status:'archived',messageId:candidate?.messageId},ownerScope)))
   return 'unverified'
 try {
  if(!isCurrent()||!hasPending(candidate))return 'stale'
  if(!confirmReviewed(candidate))return 'cancelled'
  if(!isCurrent()||!hasPending(candidate))return 'stale'
  const data=await readStatus(candidate)
  if(!isCurrent()||!hasPending(candidate))return 'stale'
  const current=captureSellerArchivedCandidate(candidate,data,ownerScope)
  if(!sameSellerArchivedCandidate(candidate,current))return 'unverified'
  return clearExact(candidate)===true?'released':'cleanup_unconfirmed'
 }catch{return 'unavailable'}
}
