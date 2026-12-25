import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {runSellerBffSqlHttpFixture} from './run-seller-bff-http-sql-benchmark.mjs'
const expected={datasetChats:100000,operators:Object.fromEntries(Array.from({length:16},(_,i)=>[i+1,{count:2*i+3,ids:[1000+i,200+i]}]))}
const worker=async(kind,id)=>{
  await delay(50)
  const e=expected.operators[id]
  return {sqlMs:5,body:kind==='unread'?{ok:true,count:e.count}:{ok:true,items:e.ids.map(id=>({id})),pagination:{page:1,pageSize:100,candidateLimit:100,total:e.ids.length,availableTotal:e.ids.length,truncated:false}}}
}
test('actual BFF exercises paired 8/16 synthetic authenticated polls and exact operator receipts',async()=>{
  // Release each round only when every paired request has arrived at the
  // actual upstream HTTP server. A serialized implementation fails rather
  // than relying on a flaky millisecond-based concurrency assertion.
  const sizes=[16,16,32,32]
  let waiting=[]
  const pairedWorker=async(kind,id)=>{
    const size=sizes[0]
    assert.ok(size)
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('Paired poll did not overlap')),2500)
      waiting.push(()=>{clearTimeout(timeout);resolve()})
      if(waiting.length===size){const batch=waiting;waiting=[];sizes.shift();for(const release of batch)release()}
    })
    return worker(kind,id)
  }
  const result=await runSellerBffSqlHttpFixture({expected,worker:pairedWorker,sleep:async()=>{}})
  assert.deepEqual(sizes,[])
  assert.equal(result.passed,true,JSON.stringify(result))
  assert.deepEqual(result.counts,{authority:192,unread:48,conversations:48,invalid:0})
  assert.deepEqual(result.report.scenarios.map(s=>[s.clients,s.unread.attempted,s.conversations.attempted]),[[8,16,16],[16,32,32]])
  assert.equal(result.maxActive,32)
  assert.deepEqual(result.sqlP95Ms,{unread:5,conversations:5})
  assert.equal(JSON.stringify(result).includes('fixture-seller-'),false)
})
test('paired fixture rejects same-shaped but wrong operator receipt and stops after first round',async()=>{
  const result=await runSellerBffSqlHttpFixture({expected,sleep:async()=>{},worker:async(kind,id)=>worker(kind,id===1?2:id)})
  assert.equal(result.passed,false)
  assert.equal(result.report.completed,false)
  assert.equal(result.report.scenarios.length,1)
  assert.equal(result.report.scenarios[0].unread.errors.semantic_mismatch,1)
  assert.equal(result.report.scenarios[0].conversations.errors.semantic_mismatch,1)
  assert.equal(result.counts.unread,8)
  assert.equal(result.counts.conversations,8)
})
