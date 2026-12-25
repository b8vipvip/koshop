import assert from 'node:assert/strict'
import test from 'node:test'
import {bindSellerVerifiedPendingRequests,getOrCreateIdempotencyKey} from '../src/utils/message-request-outcome.mjs'
class Storage {
 values=new Map()
 get length(){return this.values.size}
 key(i){return [...this.values.keys()][i]??null}
 getItem(k){return this.values.get(k)??null}
 setItem(k,v){this.values.set(k,v)}
 removeItem(k){this.values.delete(k)}
}
const scope='a'.repeat(64),tab='synthetic-tab'
const a={content:'synthetic-4rz-hn7u67'},b={content:'synthetic-2fil-2bwovx'}
test('two actual FNV32-colliding synthetic messages now have distinct SHA-256 pending keys',async()=>{
 const storage=new Storage(),owner=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
 const first=await owner.getOrCreateIdempotencyKey('42','text',a,100,()=> 'first')
 const second=await owner.getOrCreateIdempotencyKey('42','text',b,100,()=> 'second')
 assert.notEqual(first,second)
 assert.equal(storage.length,2)
 assert.ok([...storage.values.keys()].every(k=>/:[a-f0-9]{64}$/.test(k)))
 assert.equal(await owner.getOrCreateIdempotencyKey('42','text',a,200,()=> 'unsafe'),first)
 assert.equal(await owner.clearIdempotencyKey('42','text',b,first),false)
 assert.equal(await owner.clearIdempotencyKey('42','text',a,first),true)
 assert.deepEqual(owner.listPendingIdempotencyKeys('42').map(x=>x.requestId),[second])
})
test('old verified weak-fingerprint key blocks implicit replacement, stays eligible for exact status only',async()=>{
 const storage=new Storage()
 const old=getOrCreateIdempotencyKey('42','text',a,storage,100,()=> 'old-weak',tab,{stableScope:scope})
 const snapshot=new Map(storage.values)
 const owner=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
 for(const p of [a,b]){
  await assert.rejects(owner.getOrCreateIdempotencyKey('42','text',p,200,()=> 'unsafe'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
  assert.equal(await owner.clearIdempotencyKey('42','text',p,old),false)
 }
 assert.deepEqual(storage.values,snapshot)
 assert.equal(owner.listPendingIdempotencyKeys('42')[0].requestId,old)
 assert.equal(owner.clearIdempotencyKeyByRequestId('42','text',old),true)
 assert.notEqual(await owner.getOrCreateIdempotencyKey('42','text',b,300,()=> 'new'),old)
})
test('unavailable crypto and current-view loss during digest do not allocate a weak fallback',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'crypto'),storage=new Storage()
 const owner=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
 try{
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{}})
  await assert.rejects(owner.getOrCreateIdempotencyKey('42','text',a,100,()=> 'unsafe'),e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(storage.length,0)
  let active=true,release
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{subtle:{digest:()=>new Promise(r=>{release=r})}}})
  const other=bindSellerVerifiedPendingRequests(scope,()=>active,storage,tab)
  const pending=other.getOrCreateIdempotencyKey('42','text',a,100,()=> 'unsafe')
  active=false;release(new Uint8Array(32).buffer)
  await assert.rejects(pending,e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(storage.length,0)
 }finally{if(descriptor)Object.defineProperty(globalThis,'crypto',descriptor);else delete globalThis.crypto}
})

test('operation route changes while a native payload digest is pending cannot reserve an unissued ID',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'crypto'),storage=new Storage()
 let routeCurrent=true,release
 try{
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{subtle:{digest:()=>new Promise(r=>{release=r})}}})
  const owner=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
  const waiting=owner.getOrCreateIdempotencyKey('42','text',a,100,()=> 'unsafe',()=>routeCurrent)
  routeCurrent=false;release(new Uint8Array(32).buffer)
  await assert.rejects(waiting,e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE'&&/未提交/.test(e.message))
  assert.equal(storage.length,0)
 }finally{if(descriptor)Object.defineProperty(globalThis,'crypto',descriptor);else delete globalThis.crypto}
})

test('cancel while WebCrypto is pending settles immediately and discards a late fingerprint',async()=>{
 const prior=Object.getOwnPropertyDescriptor(globalThis,'crypto'),storage=new Storage()
 const controller=new AbortController()
 let complete
 try{
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{subtle:{digest:()=>new Promise(r=>{complete=r})}}})
  const owner=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
  const waiting=owner.getOrCreateIdempotencyKey('42','text',a,100,()=> 'unsafe',()=>!controller.signal.aborted,controller.signal)
  controller.abort()
  await assert.rejects(waiting,e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(storage.length,0)
  complete(new Uint8Array(32).buffer);await Promise.resolve()
  assert.equal(storage.length,0)
 }finally{if(prior)Object.defineProperty(globalThis,'crypto',prior);else delete globalThis.crypto}
})

test('source-bound media checks every earlier metadata-only key form without claiming old identity',async()=>{
 const metadata={type:'image',name:'same.png',size:3,lastModified:10}
 const current={...metadata,sourceFileHash:'c'.repeat(64)}
 for(const oldFormat of ['weak-v3','strong-v3','username-v2','tab-v1','global-v1']){
  const storage=new Storage(),owner=bindSellerVerifiedPendingRequests(scope,()=>true,storage,tab)
  let old
  if(oldFormat==='strong-v3')old=await owner.getOrCreateIdempotencyKey('42','media',metadata,100,()=> 'old-media')
  else if(oldFormat==='weak-v3')old=getOrCreateIdempotencyKey('42','media',metadata,storage,100,()=> 'old-media',tab,{stableScope:scope})
  else if(oldFormat==='username-v2')old=getOrCreateIdempotencyKey('42','media',metadata,storage,100,()=> 'old-media',tab,'possibly-renamed')
  else{
   old=getOrCreateIdempotencyKey('42','media',metadata,storage,100,()=> 'old-media',tab)
   if(oldFormat==='global-v1'){const [key]=storage.values.keys();const value=storage.getItem(key);storage.removeItem(key);storage.setItem(key.replace(':'+tab+':',':'),value)}
  }
  const snapshot=new Map(storage.values)
  await assert.rejects(owner.getOrCreateIdempotencyKey('42','media',current,200,()=> 'unsafe-replacement'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
  assert.equal(await owner.clearIdempotencyKey('42','media',current,old),false)
  assert.deepEqual(storage.values,snapshot)
  const owned=oldFormat.endsWith('-v3')
  assert.equal(owner.listPendingIdempotencyKeys('42').length,owned?1:0)
  assert.equal(owner.clearIdempotencyKeyByRequestId('42','media',old),owned)
  if(owned)assert.equal(await owner.getOrCreateIdempotencyKey('42','media',current,300,()=> 'new-media'),'new-media')
  else assert.deepEqual(storage.values,snapshot)
 }
})
