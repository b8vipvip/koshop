import assert from 'node:assert/strict'
import test from 'node:test'
import {webcrypto} from 'node:crypto'
import {readAffiliateWithdrawPendingAtomic,claimAffiliateWithdrawIdentityAtomic,completeAffiliateWithdrawIdentityAtomic} from '../src/utils/affiliateWithdrawIdentity.mjs'
import {fixtureAffiliateWithdrawIndexedDB} from './fixture-affiliate-withdraw-indexeddb.mjs'
const scope='a'.repeat(64),other='b'.repeat(64),payload={amount:'7.00',channel:'synthetic',account:'private-fixture'}
const key='koshop_affiliate_withdraw_pending:'+scope
const memory=()=>{const rows=new Map();return {rows,getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)}}
test('authoritative IDB same-scope claim and exact old receipt are linearizable across stale renderer snapshots',async()=>{
 const a=memory(),b=memory(),indexedDB=fixtureAffiliateWithdrawIndexedDB(),options={indexedDB}
 const claims=await Promise.all(Array.from({length:16},(_,i)=>claimAffiliateWithdrawIdentityAtomic(i%2?a:b,webcrypto,scope,{...payload,amount:i%2?'7':'7.00'},options)))
 assert.equal(new Set(claims.map(row=>row.requestId)).size,1)
 const first=claims[0]
 assert.equal([...a.rows.keys(),...b.rows.keys()].filter(key=>key.startsWith('koshop_affiliate_withdraw_pending:')).length,0,'Do not publish authoritative identity in renderer-local caches')
 await assert.rejects(claimAffiliateWithdrawIdentityAtomic(b,webcrypto,scope,{...payload,amount:'8'},options),{code:'WITHDRAW_PENDING_MISMATCH'})
 assert.equal(await completeAffiliateWithdrawIdentityAtomic(b,scope,first.requestId,options),true)
 const next=await claimAffiliateWithdrawIdentityAtomic(b,webcrypto,scope,payload,options)
 assert.notEqual(next.requestId,first.requestId)
 assert.equal(await completeAffiliateWithdrawIdentityAtomic(a,scope,first.requestId,options),false)
 assert.deepEqual(await readAffiliateWithdrawPendingAtomic(a,scope,options),next)
 const independent=await claimAffiliateWithdrawIdentityAtomic(a,webcrypto,other,payload,options)
 assert.notEqual(independent.requestId,next.requestId)
 assert.deepEqual(await readAffiliateWithdrawPendingAtomic(b,other,options),independent)
})
test('verified legacy intent is imported, shadow is preserved, and old shadow cannot revive completed ID',async()=>{
 const storage=memory(),indexedDB=fixtureAffiliateWithdrawIndexedDB(),options={indexedDB}
 const digest=await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([payload.amount,payload.channel,payload.account])))
 const legacy={requestId:webcrypto.randomUUID(),fingerprint:Buffer.from(digest).toString('hex')}
 storage.setItem(key,JSON.stringify(legacy))
 const raw=storage.getItem(key)
 assert.deepEqual(await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,options),legacy)
 assert.equal(await completeAffiliateWithdrawIdentityAtomic(storage,scope,legacy.requestId,options),true)
 assert.equal(await readAffiliateWithdrawPendingAtomic(storage,scope,options),null)
 assert.equal(storage.getItem(key),raw)
 const next=await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,options)
 assert.notEqual(next.requestId,legacy.requestId)
 storage.removeItem(key)
 await assert.rejects(readAffiliateWithdrawPendingAtomic(storage,scope,options),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'},'Detected legacy writer must fail closed')
 storage.setItem(key,raw)
 assert.deepEqual(await readAffiliateWithdrawPendingAtomic(storage,scope,options),next)
})
test('IDB failure or revoked action never falls back to a cached renderer state',async()=>{
 const storage=memory(),indexedDB=fixtureAffiliateWithdrawIndexedDB()
 await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{indexedDB:null}),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
 const release=indexedDB.hold();let current=true
 const waiting=claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{indexedDB,isCurrent:()=>current})
 current=false;release()
 await assert.rejects(waiting,{name:'AbortError'})
 assert.equal(await readAffiliateWithdrawPendingAtomic(storage,scope,{indexedDB}),null)
})

test('a captured retry cannot reserve any replacement after another tab resolves its exact ID',async()=>{
 const storage=memory(),indexedDB=fixtureAffiliateWithdrawIndexedDB(),options={indexedDB}
 const original=await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{...options,expectedRequestId:null})
 const captured=await readAffiliateWithdrawPendingAtomic(storage,scope,options)
 assert.deepEqual(captured,original)
 await completeAffiliateWithdrawIdentityAtomic(storage,scope,original.requestId,options)
 await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{...options,expectedRequestId:captured.requestId}),{code:'WITHDRAW_PENDING_CHANGED'})
 assert.equal(await readAffiliateWithdrawPendingAtomic(storage,scope,options),null)
 const replacement=await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{...options,expectedRequestId:null})
 await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{...options,expectedRequestId:captured.requestId}),{code:'WITHDRAW_PENDING_CHANGED'})
 assert.deepEqual(await readAffiliateWithdrawPendingAtomic(storage,scope,options),replacement)
})


test('missing IDB state with surviving initialization marker is storage loss, never a fresh financial intent',async()=>{
 const storage=memory(),indexedDB=fixtureAffiliateWithdrawIndexedDB(),options={indexedDB}
 await claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,options)
 const lost=fixtureAffiliateWithdrawIndexedDB()
 await assert.rejects(claimAffiliateWithdrawIdentityAtomic(storage,webcrypto,scope,payload,{indexedDB:lost}),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
 await assert.rejects(readAffiliateWithdrawPendingAtomic(storage,scope,{indexedDB:lost}),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
 const broken={...memory(),setItem(){throw Error('quota')}}
 await assert.rejects(claimAffiliateWithdrawIdentityAtomic(broken,webcrypto,scope,payload,{indexedDB:fixtureAffiliateWithdrawIndexedDB()}),{code:'WITHDRAW_IDENTITY_UNAVAILABLE'})
})
