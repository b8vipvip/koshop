import assert from 'node:assert/strict'
import test from 'node:test'
import {createSellerPendingTabLease} from '../src/utils/seller-pending-tab-lease.mjs'
import {createSellerVerifiedPendingIdentity} from '../src/utils/seller-verified-pending-identity.mjs'

class FakeLocks {
 held=new Set()
 async request(name,options,callback){
  assert.equal(options.ifAvailable,true)
  assert.equal(options.mode,'exclusive')
  if(this.held.has(name))return callback(null)
  this.held.add(name)
  try{return await callback({name})}finally{this.held.delete(name)}
 }
}
class Storage {
 values=new Map()
 get length(){return this.values.size}
 key(i){return [...this.values.keys()][i]??null}
 getItem(k){return this.values.get(k)??null}
 setItem(k,v){this.values.set(k,v)}
 removeItem(k){this.values.delete(k)}
}
const verified='a'.repeat(64)
const response=()=>({ok:true,status:200,json:async()=>({ok:true,scope:verified})})
const settle=()=>new Promise(setImmediate)
test('cloned namespace cannot become a second live document; fresh tab can',async()=>{
 const locks=new FakeLocks()
 const first=createSellerPendingTabLease(()=> 'cloned-tab',locks)
 const clone=createSellerPendingTabLease(()=> 'cloned-tab',locks)
 const fresh=createSellerPendingTabLease(()=> 'independent-tab',locks)
 assert.equal((await first.ensure()).scope,'cloned-tab')
 await assert.rejects(clone.ensure(),e=>e.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE'&&/另一个页面/.test(e.message))
 assert.equal((await fresh.ensure()).scope,'independent-tab')
 assert.equal(clone.current(),undefined)
 first.release();await Promise.resolve()
 assert.equal((await clone.ensure()).scope,'cloned-tab')
 clone.release();fresh.release()
})
test('same document single-flight and changed session scope fail closed; release/reacquire creates new claim',async()=>{
 const locks=new FakeLocks();let scope='original'
 const lease=createSellerPendingTabLease(()=>scope,locks)
 const [one,two]=await Promise.all([lease.ensure(),lease.ensure()])
 assert.equal(one,two);assert.equal(lease.current(),one)
 scope='replacement'
 assert.equal(lease.current(),undefined)
 await assert.rejects(lease.ensure(),e=>/标识已变更/.test(e.message))
 scope='original';lease.release();await Promise.resolve()
 const restored=await lease.ensure()
 assert.equal(restored.scope,'original');assert.notEqual(restored,one)
 lease.release()
})
test('unsupported Web Locks, callback delayed past timeout, and pagehide while acquiring fail closed',async()=>{
 const unsupported=createSellerPendingTabLease(()=> 'tab',null)
 await assert.rejects(unsupported.ensure(),e=>e.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE')
 let callback
 const fake={request:(_name,_options,cb)=>{callback=cb;return Promise.resolve()}}
 const late=createSellerPendingTabLease(()=> 'tab',fake,20)
 const waiting=late.ensure()
 await assert.rejects(waiting,e=>/超时/.test(e.message))
 assert.equal(callback({name:'tab'}),undefined)
 assert.equal(late.current(),undefined)
 const leaving=createSellerPendingTabLease(()=> 'tab',fake)
 const waiting2=leaving.ensure();leaving.release()
 await assert.rejects(waiting2,e=>/页面已关闭/.test(e.message))
 assert.equal(callback({name:'tab'}),undefined)
 assert.equal(leaving.current(),undefined)
})
test('actual verified identity loader blocks cloned page before server lookup, and independent tab gets distinct pending ID',async()=>{
 const locks=new FakeLocks(),storage=new Storage()
 let firstLookups=0,cloneLookups=0,freshLookups=0
 const firstLease=createSellerPendingTabLease(()=> 'copied-tab',locks),cloneLease=createSellerPendingTabLease(()=> 'copied-tab',locks),freshLease=createSellerPendingTabLease(()=> 'fresh-tab',locks)
 const first=createSellerVerifiedPendingIdentity(()=>true,async()=>{firstLookups++;return response()},storage,undefined,firstLease)
 const clone=createSellerVerifiedPendingIdentity(()=>true,async()=>{cloneLookups++;return response()},storage,undefined,cloneLease)
 const fresh=createSellerVerifiedPendingIdentity(()=>true,async()=>{freshLookups++;return response()},storage,undefined,freshLease)
 const p={content:'synthetic same content'}
 const a=await first.get(),idA=await a.requests.getOrCreateIdempotencyKey('42','text',p,100,()=> 'first-id')
 await assert.rejects(clone.get(),e=>/另一个页面/.test(e.message))
 assert.equal(cloneLookups,0);assert.equal(storage.length,1)
 const b=await fresh.get(),idB=await b.requests.getOrCreateIdempotencyKey('42','text',p,101,()=> 'independent-id')
 assert.notEqual(idA,idB)
 assert.equal(firstLookups,1);assert.equal(freshLookups,1)
 firstLease.release();await settle()
 assert.equal(first.current(),undefined)
 const recovered=await clone.get()
 assert.equal(await recovered.requests.getOrCreateIdempotencyKey('42','text',p,200,()=> 'unsafe'),idA)
 assert.equal(cloneLookups,1)
 assert.equal(storage.length,2)
 cloneLease.release();freshLease.release()
})
test('old document claim cannot reserve a pending ID after pagehide or BFCache reacquisition',async()=>{
 const locks=new FakeLocks(),storage=new Storage(),lease=createSellerPendingTabLease(()=> 'tab',locks)
 const identity=createSellerVerifiedPendingIdentity(()=>true,async()=>response(),storage,undefined,lease)
 const previous=await identity.get()
 const originalCrypto=Object.getOwnPropertyDescriptor(globalThis,'crypto')
 let finish
 try{
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{subtle:{digest:()=>new Promise(r=>{finish=r})}}})
  const p=previous.requests.getOrCreateIdempotencyKey('42','text',{content:'synthetic'},100,()=> 'unsafe')
  lease.release();await settle()
  const restored=await identity.get()
  assert.notEqual(restored,previous)
  finish(new Uint8Array(32).buffer)
  await assert.rejects(p,e=>e.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')
  assert.equal(storage.length,0)
 }finally{if(originalCrypto)Object.defineProperty(globalThis,'crypto',originalCrypto);else delete globalThis.crypto;lease.release()}
})
test('same document release and changed upstream stable seller identity blocks silent replacement',async()=>{
 const locks=new FakeLocks(),storage=new Storage(),lease=createSellerPendingTabLease(()=> 'tab',locks)
 let scope=verified
 const identity=createSellerVerifiedPendingIdentity(()=>true,async()=>({ok:true,json:async()=>({ok:true,scope})}),storage,undefined,lease)
 const old=await identity.get()
 const id=await old.requests.getOrCreateIdempotencyKey('42','text',{content:'fixture'},100,()=> 'old-id')
 lease.release();await settle();scope='b'.repeat(64)
 await assert.rejects(identity.get(),e=>/卖家发送身份已变更/.test(e.message))
 assert.equal(identity.current(),undefined)
 assert.equal(JSON.parse([...storage.values.values()][0]).requestId,id)
 lease.release()
})


test('held document detecting missing sessionStorage namespace refuses replacement creation',async()=>{
 const locks=new FakeLocks();let scope='original';const reads=[]
 const lease=createSellerPendingTabLease(allowCreate=>{reads.push(allowCreate);if(!scope&&allowCreate)scope='unsafe-replacement';return scope},locks)
 await lease.ensure()
 scope=undefined
 assert.equal(lease.current(),undefined)
 await assert.rejects(lease.ensure(),e=>e.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE')
 assert.equal(scope,undefined)
 assert.deepEqual(reads,[true,false,false,false])
 lease.release()
})


test('a formerly verified owner cannot clear durable old IDs after document lease release',async()=>{
 const locks=new FakeLocks(),storage=new Storage(),lease=createSellerPendingTabLease(()=> 'tab',locks)
 const identity=createSellerVerifiedPendingIdentity(()=>true,async()=>response(),storage,undefined,lease)
 const owner=await identity.get(),payload={content:'fixture'}
 const id=await owner.requests.getOrCreateIdempotencyKey('42','text',payload,100,()=> 'old-id')
 const before=new Map(storage.values)
 lease.release()
 assert.equal(await owner.requests.clearIdempotencyKey('42','text',payload,id),false)
 assert.equal(owner.requests.clearIdempotencyKeyByRequestId('42','text',id),false)
 assert.deepEqual(storage.values,before)
})
