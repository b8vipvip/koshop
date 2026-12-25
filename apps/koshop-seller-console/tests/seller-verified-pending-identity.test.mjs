import assert from 'node:assert/strict'
import test from 'node:test'
import {bindSellerPendingRequests,bindSellerVerifiedPendingRequests,getOrCreateIdempotencyKey} from '../src/utils/message-request-outcome.mjs'
import {createSellerVerifiedPendingIdentity} from '../src/utils/seller-verified-pending-identity.mjs'

class Storage {
 values=new Map()
 get length(){return this.values.size}
 key(i){return [...this.values.keys()][i]??null}
 getItem(key){return this.values.get(key)??null}
 setItem(key,value){this.values.set(key,value)}
 removeItem(key){this.values.delete(key)}
}
const a='a'.repeat(64),b='b'.repeat(64),tab='synthetic-same-tab'
const response=scope=>({ok:true,status:200,json:async()=>({ok:true,scope})})
test('opaque stable identity replaces username key; account recreation isolates same-name records and re-login recovers exact ID',async()=>{
 const storage=new Storage(),payload={content:'synthetic'}
 const ownerA=bindSellerVerifiedPendingRequests(a,()=>true,storage,tab)
 const ownerB=bindSellerVerifiedPendingRequests(b,()=>true,storage,tab)
 for(const action of ['text','card','media']){
  const first=await ownerA.getOrCreateIdempotencyKey('42',action,payload,100,()=> 'owner-a-'+action)
  const second=await ownerB.getOrCreateIdempotencyKey('42',action,payload,100,()=> 'owner-b-'+action)
  assert.notEqual(first,second)
  assert.equal(ownerA.clearIdempotencyKeyByRequestId('42',action,second),false)
  assert.equal(await ownerB.clearIdempotencyKey('42',action,payload,first),false)
  const relogin=bindSellerVerifiedPendingRequests(a,()=>true,storage,tab)
  assert.equal(await relogin.getOrCreateIdempotencyKey('42',action,payload,200,()=> 'unsafe'),first)
 }
 assert.equal(ownerA.listPendingIdempotencyKeys('42').length,3)
 assert.equal(ownerB.listPendingIdempotencyKeys('42').length,3)
 assert.ok([...storage.values.keys()].every(k=>k.startsWith('koshop:pending-send:v3:')))
})
test('matching username-only records under any prior name and older unknown keys are preserved without status or replacement',async()=>{
 const payload={content:'synthetic retained'}
 for(const kind of ['old-name-v2','tab-v1','global-v1']){
  const storage=new Storage()
  let old
  if(kind==='old-name-v2')old=bindSellerPendingRequests('possibly-renamed:old',()=>true,storage,tab).getOrCreateIdempotencyKey('42','text',payload,100,()=> 'old-unknown')
  else{
   old=getOrCreateIdempotencyKey('42','text',payload,storage,100,()=> 'old-unknown',tab)
   if(kind==='global-v1'){const [k]=storage.values.keys();const v=storage.getItem(k);storage.removeItem(k);storage.setItem(k.replace(':'+tab+':',':'),v)}
  }
  const snapshot=new Map(storage.values)
  for(const scope of [a,b]){
   const current=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
   assert.deepEqual(current.listPendingIdempotencyKeys('42'),[])
   await assert.rejects(current.getOrCreateIdempotencyKey('42','text',payload,200,()=> 'unsafe'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
   assert.equal(await current.clearIdempotencyKey('42','text',payload,old),false)
   assert.equal(current.clearIdempotencyKeyByRequestId('42','text',old),false)
   assert.deepEqual(storage.values,snapshot)
   const next=await current.getOrCreateIdempotencyKey('42','text',{content:'explicitly different message'},200,()=> 'new')
   assert.equal(current.clearIdempotencyKeyByRequestId('42','text',next),true)
  }
 }
})
test('live verification is single-flight, rejects malformed and missing endpoint, and never falls back to username',async()=>{
 const storage=new Storage();let resolve,calls=0
 const loader=createSellerVerifiedPendingIdentity(()=>true,(url,init)=>{calls++;assert.equal(url,'/api/koshop-seller/messages/pending-scope');assert.equal(init.cache,'no-store');assert.ok(init.signal instanceof AbortSignal);return new Promise(r=>{resolve=r})},storage,tab)
 const first=loader.get(),second=loader.get();assert.equal(calls,1)
 resolve(response(a));const one=await first,two=await second
 assert.equal(one,two);assert.equal(loader.current(),one);assert.equal(one.scope,a)
 assert.equal(storage.length,0)
 for(const bad of [{ok:false,status:404,json:async()=>({})},response('not-hex'),{ok:true,status:200,json:async()=>({ok:true})}]){
  const unavailable=createSellerVerifiedPendingIdentity(()=>true,async()=>bad,storage,tab)
  await assert.rejects(unavailable.get(),e=>e.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE')
  assert.equal(unavailable.current(),undefined);assert.equal(storage.length,0)
 }
})
test('late identity cannot bind a replaced seller, and explicit mismatch freezes the original scope without re-request',async()=>{
 const storage=new Storage(),payload={content:'synthetic'}
 let active=true,resolve
 const old=createSellerVerifiedPendingIdentity(()=>active,()=>new Promise(r=>{resolve=r}),storage,tab)
 const waiting=old.get();active=false;resolve(response(a))
 await assert.rejects(waiting,e=>e.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE')
 assert.equal(storage.length,0)
 let fetches=0
 const current=createSellerVerifiedPendingIdentity(()=>true,async()=>{fetches++;return response(b)},storage,tab)
 const owner=await current.get()
 await owner.requests.getOrCreateIdempotencyKey('42','text',payload,100,()=> 'old-receipt')
 const snapshot=new Map(storage.values)
 assert.equal(current.rejectResponse({status:409,headers:new Headers()},owner),false)
 assert.equal(current.current(),owner)
 assert.equal(current.rejectResponse({status:409,headers:new Headers({'x-koshop-seller-pending-scope-changed':'1'})},owner),true)
 assert.equal(current.current(),undefined)
 await assert.rejects(current.get(),e=>e.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE')
 assert.throws(()=>owner.requests.getOrCreateIdempotencyKey('42','text',payload,200,()=> 'unsafe'),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
 assert.deepEqual(storage.values,snapshot)
 assert.equal(fetches,1)
})

test('losing tab identity during the same verified page cannot allocate a replacement pending ID',async()=>{
 const prior=globalThis.window,local=new Storage(),session=new Storage()
 globalThis.window={localStorage:local,sessionStorage:session}
 try{
  const owner=bindSellerVerifiedPendingRequests(a,()=>true)
  const payload={content:'synthetic pending'}
  const old=await owner.getOrCreateIdempotencyKey('42','text',payload,100,()=> 'old-token')
  const snapshot=new Map(local.values)
  session.removeItem('koshop:send-tab-scope')
  assert.throws(()=>owner.getOrCreateIdempotencyKey('42','text',payload,200,()=> 'unsafe-new-token'),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE'&&/会话标识已变更/.test(e.message))
  assert.throws(()=>owner.listPendingIdempotencyKeys('42'),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.deepEqual(local.values,snapshot)
  // The captured receipt may still safely clear exactly its own prior key.
  assert.equal(owner.clearIdempotencyKeyByRequestId('42','text',old),true)
  assert.equal(local.length,0)
 }finally{if(prior===undefined)delete globalThis.window;else globalThis.window=prior}
})
