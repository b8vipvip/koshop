import assert from 'node:assert/strict'
import test from 'node:test'
import { webcrypto } from 'node:crypto'
import { canonicalAffiliateWithdrawAmount, readAffiliateWithdrawPending, claimAffiliateWithdrawIdentity, completeAffiliateWithdrawIdentity, affiliateWithdrawReceiptMatches, affiliateWithdrawAbandonReceiptMatches } from '../src/utils/affiliateWithdrawIdentity.mjs'
function fixture(){
  const rows=new Map(),queues=new Map()
  const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)}
  const locks={request:async(k,fn)=>{const prior=queues.get(k)||Promise.resolve();let release;const held=new Promise(r=>release=r);queues.set(k,prior.then(()=>held));await prior;try{return await fn()}finally{release()}}}
  return {storage,locks,rows}
}
const scope='a'.repeat(64),other='b'.repeat(64),payload={amount:'7.00',channel:'synthetic',account:'fixture'}
test('concurrent tabs and refresh reuse exact amount and opaque request identity',async()=>{
  const {storage,locks,rows}=fixture()
  const all=await Promise.all(Array.from({length:16},(_,i)=>claimAffiliateWithdrawIdentity(storage,locks,webcrypto,scope,{...payload,amount:i%2?'7':'7.00'})))
  assert.equal(new Set(all.map(x=>x.requestId)).size,1)
  assert.equal(rows.size,1)
  assert.equal(JSON.stringify([...rows.values()]).includes('fixture'),false)
  assert.equal(JSON.stringify([...rows.values()]).includes('7.00'),false)
  const pending=readAffiliateWithdrawPending(storage,scope)
  assert.equal(pending.requestId,all[0].requestId)
  await assert.rejects(claimAffiliateWithdrawIdentity(storage,locks,webcrypto,scope,{...payload,amount:'8'}),{code:'WITHDRAW_PENDING_MISMATCH'})
  const b=await claimAffiliateWithdrawIdentity(storage,locks,webcrypto,other,payload)
  assert.notEqual(b.requestId,pending.requestId)
  assert.equal(await completeAffiliateWithdrawIdentity(storage,locks,scope,b.requestId),false)
  assert.equal(readAffiliateWithdrawPending(storage,scope).requestId,pending.requestId)
  assert.equal(await completeAffiliateWithdrawIdentity(storage,locks,scope,pending.requestId),true)
  assert.equal(readAffiliateWithdrawPending(storage,scope),null)
  assert.equal(readAffiliateWithdrawPending(storage,other).requestId,b.requestId)
})
test('unsafe amount, malformed state, no storage or lock, wrong receipt all fail closed',async()=>{
  for(const value of ['0','0.00','1.001','-1','1e2','1.','abc','9999999999999999999'])assert.equal(canonicalAffiliateWithdrawAmount(value),null)
  assert.equal(canonicalAffiliateWithdrawAmount('0007.5'),'7.50')
  const {storage,locks,rows}=fixture()
  rows.set('koshop_affiliate_withdraw_pending:'+scope,'broken')
  await assert.rejects(claimAffiliateWithdrawIdentity(storage,locks,webcrypto,scope,payload),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  rows.clear()
  await assert.rejects(claimAffiliateWithdrawIdentity(storage,undefined,webcrypto,scope,payload),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  const broken={...storage,setItem(){throw Error('quota')}}
  await assert.rejects(claimAffiliateWithdrawIdentity(broken,locks,webcrypto,scope,payload),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  const a=await claimAffiliateWithdrawIdentity(storage,locks,webcrypto,scope,payload)
  assert.equal(affiliateWithdrawReceiptMatches(null,a.requestId),false)
  assert.equal(affiliateWithdrawReceiptMatches({id:0,request_id:a.requestId},a.requestId),false)
  assert.equal(affiliateWithdrawReceiptMatches({id:1,request_id:'wrong'},a.requestId),false)
  assert.equal(affiliateWithdrawReceiptMatches({id:1,request_id:a.requestId},a.requestId),true)
})

test('a revoked action cannot claim or erase an already durable request',async()=>{
  const {storage,locks}=fixture()
  const saved=await claimAffiliateWithdrawIdentity(storage,locks,webcrypto,scope,payload)
  await assert.rejects(claimAffiliateWithdrawIdentity(storage,locks,webcrypto,scope,payload,()=>false),{name:'AbortError'})
  assert.deepEqual(readAffiliateWithdrawPending(storage,scope),saved)
  assert.equal(readAffiliateWithdrawPending(storage,other),null)
})


test('only an exact nonfinancial fence is abandonment proof, never a positive or contradictory receipt',()=>{
  const id='7f16f8a3-0c35-4d05-a3fc-bb39418710ab'
  const proof={id:0,request_id:id,abandoned:true,status:'abandoned_before_submit'}
  assert.equal(affiliateWithdrawAbandonReceiptMatches(proof,id),true)
  for(const invalid of [null,{...proof,id:1},{...proof,id:'0'},{...proof,abandoned:false},{...proof,status:'pending_review'},{...proof,request_id:'other'}]){
    assert.equal(affiliateWithdrawAbandonReceiptMatches(invalid,id),false)
  }
  assert.equal(affiliateWithdrawReceiptMatches({...proof,id:2},id),false)
})
