import assert from 'node:assert/strict'
import test from 'node:test'
import {bindSellerVerifiedPendingRequests,recordSellerCleanupResult} from '../src/utils/message-request-outcome.mjs'
class Storage {
 values=new Map()
 mode='normal'
 get length(){return this.values.size}
 key(i){return [...this.values.keys()][i]??null}
 getItem(k){return this.values.get(k)??null}
 setItem(k,v){if(this.mode==='denied')throw Error('storage denied');this.values.set(k,v)}
 removeItem(k){if(this.mode==='denied')throw Error('storage denied');if(this.mode!=='noop')this.values.delete(k)}
}
const scope='a'.repeat(64),tab='fixture-tab'
const payload={content:'synthetic receipt'}
test('confirmed receipt with no-op removal is not reported cleared, durable old ID retains terminal marker and blocks repeat',async()=>{
 const s=new Storage(),owner=bindSellerVerifiedPendingRequests(scope,()=>true,s,tab)
 const id=await owner.getOrCreateIdempotencyKey('42','text',payload,100,()=> 'old-id')
 s.mode='noop'
 assert.equal(await owner.clearIdempotencyKey('42','text',payload,id),false)
 assert.equal(s.length,1)
 assert.equal(JSON.parse([...s.values.values()][0]).terminalKnown,true)
 const reloaded=bindSellerVerifiedPendingRequests(scope,()=>true,s,tab)
 await assert.rejects(reloaded.getOrCreateIdempotencyKey('42','text',payload,200,()=> 'unsafe'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
 assert.equal(reloaded.listPendingIdempotencyKeys('42')[0].requestId,id)
 s.mode='normal';assert.equal(reloaded.clearIdempotencyKeyByRequestId('42','text',id),true)
 assert.equal(s.length,0)
 assert.equal(await reloaded.getOrCreateIdempotencyKey('42','text',payload,300,()=> 'new-id'),'new-id')
})
test('storage write and delete denial preserve old record and same-page fail-closed guard, no false clearance',async()=>{
 const s=new Storage(),owner=bindSellerVerifiedPendingRequests(scope,()=>true,s,tab)
 const id=await owner.getOrCreateIdempotencyKey('43','text',payload,100,()=> 'old-id')
 const before=new Map(s.values)
 s.mode='denied'
 assert.equal(owner.clearIdempotencyKeyByRequestId('43','text',id),false)
 assert.deepEqual(s.values,before)
 await assert.rejects(owner.getOrCreateIdempotencyKey('43','text',payload,200,()=> 'unsafe'),e=>e.code==='IDEMPOTENCY_STATUS_REQUIRED')
 s.mode='normal';assert.equal(owner.clearIdempotencyKeyByRequestId('43','text',id),true)
 assert.equal(s.length,0)
})

test('a replaced record observed before deletion is never removed by an older acknowledgement',async()=>{
 const s=new Storage(),owner=bindSellerVerifiedPendingRequests(scope,()=>true,s,tab)
 const id=await owner.getOrCreateIdempotencyKey('44','text',payload,100,()=> 'old-id')
 const [key]=s.values.keys()
 const previous=JSON.parse(s.values.get(key))
 let reads=0,removals=0
 const get=s.getItem.bind(s)
 s.getItem=k=>{if(k===key&&++reads===2)s.values.set(key,JSON.stringify({...previous,requestId:'another-new-id'}));return get(k)}
 s.removeItem=()=>{removals++}
 assert.equal(await owner.clearIdempotencyKey('44','text',payload,id),false)
 assert.equal(removals,0)
 assert.equal(JSON.parse(s.values.get(key)).requestId,'another-new-id')
})


test('cleanup notification state is bounded and an unrelated successful receipt cannot clear another warning',()=>{
 const state={ids:new Set(),overflow:false}
 recordSellerCleanupResult(state,'first',false);recordSellerCleanupResult(state,'second',false)
 recordSellerCleanupResult(state,'unrelated',true)
 assert.deepEqual([...state.ids],['first','second'])
 recordSellerCleanupResult(state,'first',true)
 assert.deepEqual([...state.ids],['second'])
 for(let i=0;i<300;i++)recordSellerCleanupResult(state,'extra-'+i,false)
 assert.equal(state.ids.size,256);assert.equal(state.overflow,true)
})
