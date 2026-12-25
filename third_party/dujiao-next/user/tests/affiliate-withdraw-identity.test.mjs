import assert from 'node:assert/strict'
import test from 'node:test'
import { webcrypto } from 'node:crypto'
import { canonicalAffiliateWithdrawAmount, readAffiliateWithdrawPendingAtomic, claimAffiliateWithdrawIdentityAtomic, completeAffiliateWithdrawIdentityAtomic, affiliateWithdrawReceiptMatches, affiliateWithdrawAbandonReceiptMatches } from '../src/utils/affiliateWithdrawIdentity.mjs'
import {fixtureAffiliateWithdrawIndexedDB} from './fixture-affiliate-withdraw-indexeddb.mjs'
function fixture(){
  const rows=new Map(),indexedDB=fixtureAffiliateWithdrawIndexedDB()
  const storage={getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)}
  return {storage,indexedDB,options:{indexedDB},rows}
}
const scope='a'.repeat(64),other='b'.repeat(64),payload={amount:'7.00',channel:'synthetic',account:'fixture'}
test('concurrent tabs and refresh reuse exact amount and opaque request identity',async()=>{
  const {storage,indexedDB,options,rows}=fixture()
  const all=await Promise.all(Array.from({length:16},(_,i)=>claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,{...payload,amount:i%2?'7':'7.00'},options)))
  assert.equal(new Set(all.map(x=>x.requestId)).size,1)
  assert.equal(rows.size,1)
  assert.ok(rows.has('koshop_affiliate_withdraw_v2_initialized:'+scope))
  assert.equal(JSON.stringify([...rows.values()]).includes('fixture'),false)
  assert.equal(JSON.stringify([...rows.values()]).includes('7.00'),false)
  assert.equal(JSON.stringify(indexedDB.snapshot()).includes('fixture'),false)
  assert.equal(JSON.stringify(indexedDB.snapshot()).includes('7.00'),false)
  const pending=await readAffiliateWithdrawPendingAtomic(storage,scope,options)
  assert.equal(pending.requestId,all[0].requestId)
  await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,{...payload,amount:'8'},options),{code:'WITHDRAW_PENDING_MISMATCH'})
  const b=await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,other,payload,options)
  assert.notEqual(b.requestId,pending.requestId)
  assert.equal(await completeAffiliateWithdrawIdentityAtomic(storage,scope,b.requestId,options),false)
  assert.equal((await readAffiliateWithdrawPendingAtomic(storage,scope,options)).requestId,pending.requestId)
  assert.equal(await completeAffiliateWithdrawIdentityAtomic(storage,scope,pending.requestId,options),true)
  assert.equal(await readAffiliateWithdrawPendingAtomic(storage,scope,options),null)
  assert.equal((await readAffiliateWithdrawPendingAtomic(storage,other,options)).requestId,b.requestId)
})
test('unsafe amount, malformed state, no storage or transaction, wrong receipt all fail closed',async()=>{
  for(const value of ['0','0.00','1.001','-1','1e2','1.','abc','9999999999999999999'])assert.equal(canonicalAffiliateWithdrawAmount(value),null)
  assert.equal(canonicalAffiliateWithdrawAmount('0007.5'),'7.50')
  const {storage,indexedDB,options,rows}=fixture()
  rows.set('koshop_affiliate_withdraw_pending:'+scope,'broken')
  await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,options),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  rows.clear()
  await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{indexedDB:null}),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  const broken={...storage,setItem(){throw Error('quota')}}
  await assert.rejects(claimAffiliateWithdrawIdentityAtomic(broken,webcrypto,scope,payload,options),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
  const a=await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,options)
  assert.equal(affiliateWithdrawReceiptMatches(null,a.requestId),false)
  assert.equal(affiliateWithdrawReceiptMatches({id:0,request_id:a.requestId},a.requestId),false)
  assert.equal(affiliateWithdrawReceiptMatches({id:1,request_id:'wrong'},a.requestId),false)
  assert.equal(affiliateWithdrawReceiptMatches({id:1,request_id:a.requestId},a.requestId),true)
})

test('a revoked action cannot claim or erase an already durable request',async()=>{
  const {storage,options}=fixture()
  const saved=await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,options)
  await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{...options,isCurrent:()=>false}),{name:'AbortError'})
  assert.deepEqual(await readAffiliateWithdrawPendingAtomic(storage,scope,options),saved)
  assert.equal(await readAffiliateWithdrawPendingAtomic(storage,other,options),null)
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
