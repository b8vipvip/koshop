import assert from 'node:assert/strict'
import test from 'node:test'
import {createSellerPendingStatusSweep} from '../src/utils/seller-pending-status-sweep.mjs'
test('cursor rotates after last examined key even when preceding committed records disappear',()=>{
 let now=0
 const manager=createSellerPendingStatusSweep(()=>now)
 const rows=Array.from({length:45},(_,i)=>({action:'text',requestId:String(i).padStart(2,'0')}))
 const a=manager.begin('A')
 for(const row of a.select(rows))a.advance(row)
 assert.equal(manager.begin('A'),null)
 a.finish()
 assert.equal(manager.begin('A',true),null)
 now=15000;const b=manager.begin('A',true)
 assert.equal(b.select(rows.slice(3))[0].requestId,'20')
 for(const row of b.select(rows.slice(3)))b.advance(row)
 b.finish()
 now+=15000;const c=manager.begin('A',true)
 assert.equal(c.select(rows.slice(17))[0].requestId,'40')
})
test('expired budget stops the old lease and delayed finish never unlocks a replacement view',()=>{
 let now=0
 const manager=createSellerPendingStatusSweep(()=>now)
 const a=manager.begin('A')
 assert.equal(a.remaining(),12000)
 now=12001;assert.equal(a.remaining(),0)
 const b=manager.begin('B')
 assert.equal(a.remaining(),0)
 a.advance({requestId:'zz'});a.finish()
 assert.equal(manager.begin('B'),null)
 assert.equal(b.select([{action:'text',requestId:'x'}])[0].requestId,'x')
 b.finish()
 assert.ok(manager.begin('B'))
})

test('archived records stay durable but are not queried repeatedly in the same view',()=>{
 const manager=createSellerPendingStatusSweep(()=>0),rows=[{action:'text',requestId:'a'},{action:'text',requestId:'b'}]
 const first=manager.begin('A');first.advance(rows[0]);first.rememberArchived(rows[0]);first.finish()
 const second=manager.begin('A');assert.deepEqual(second.select(rows),[rows[1]])
 second.finish()
 const third=manager.begin('B');assert.deepEqual(third.select(rows),rows)
})
