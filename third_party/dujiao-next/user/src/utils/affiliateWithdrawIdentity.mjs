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
export function readAffiliateWithdrawPending(storage,scope){
  const key=storageKey(scope)
  let raw
  try{raw=storage.getItem(key)}catch{throw unavailable()}
  if(raw===null)return null
  try{
    const row=JSON.parse(raw)
    if(!row||typeof row!=='object'||!idPattern.test(row.requestId)||!fingerprintPattern.test(row.fingerprint))throw unavailable()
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
export async function claimAffiliateWithdrawIdentity(storage,locks,cryptoApi,scope,payload,isCurrent=()=>true){
  const ensureCurrent=()=>{if(!isCurrent())throw new DOMException('Withdrawal scope changed','AbortError')}
  ensureCurrent()
  const key=storageKey(scope),digest=await fingerprint(cryptoApi,payload)
  ensureCurrent()
  if(!locks?.request||!cryptoApi?.randomUUID)throw unavailable()
  return await locks.request(key,async()=>{
    ensureCurrent()
    const pending=readAffiliateWithdrawPending(storage,scope)
    if(pending){
      if(pending.fingerprint!==digest)throw Object.assign(new Error('Different pending withdrawal'),{code:'WITHDRAW_PENDING_MISMATCH'})
      return pending
    }
    const requestId=cryptoApi.randomUUID()
    if(!idPattern.test(requestId))throw unavailable()
    const record={requestId,fingerprint:digest}
    try{
      storage.setItem(key,JSON.stringify(record))
      const committed=readAffiliateWithdrawPending(storage,scope)
      if(committed?.requestId!==requestId||committed.fingerprint!==digest)throw unavailable()
    }catch{throw unavailable()}
    return record
  })
}
export async function completeAffiliateWithdrawIdentity(storage,locks,scope,requestId){
  const key=storageKey(scope)
  if(!idPattern.test(requestId)||!locks?.request)throw unavailable()
  return await locks.request(key,async()=>{
    const pending=readAffiliateWithdrawPending(storage,scope)
    if(pending?.requestId!==requestId)return false
    try{storage.removeItem(key)}catch{throw unavailable()}
    return true
  })
}
export function affiliateWithdrawReceiptMatches(receipt,requestId){
  return Boolean(receipt&&receipt.request_id===requestId&&receipt.abandoned!==true&&Number.isSafeInteger(receipt.id)&&receipt.id>0)
}


// A durable nonfinancial fence has a distinct exact terminal proof.
// A null, malformed, or merely unsuccessful response cannot release it.
export function affiliateWithdrawAbandonReceiptMatches(receipt,requestId){
  return Boolean(receipt&&receipt.request_id===requestId&&receipt.id===0&&receipt.abandoned===true&&receipt.status==='abandoned_before_submit')
}
