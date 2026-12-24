import assert from 'node:assert/strict'
import test from 'node:test'
import * as loaderModule from '../src/utils/conversation-loader.mjs'
const {createConversationLoader,validateSellerMessagePage}=loaderModule

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function page(items=[],hasOlder=false){return {ok:true,items,pagination:{mode:'latest',limit:50,hasOlder,hasMore:false,nextBeforeId:items[0]?.id??null,nextAfterId:items.at(-1)?.id??0}}}
function conversation(id,name){return {ok:true,conversation:{id,buyerName:name}}}
function response(data, ok = true) {
  return { ok, json: async () => data }
}

test('late responses from a previous buyer cannot replace the current conversation', async () => {
  const requests = []
  const loader = createConversationLoader((url, options) => {
    const pending = deferred()
    requests.push({ url, signal: options.signal, ...pending })
    return pending.promise
  })

  const oldLoad = loader.load('101')
  const currentLoad = loader.load('202')
  assert.equal(requests.length, 4)
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[1].signal.aborted, true)

  requests[2].resolve(response(conversation(202,'Buyer B')))
  requests[3].resolve(response(page([{id:42}])))
  const current = await currentLoad
  assert.equal(current.chatId, '202')
  assert.equal(current.conversation.buyerName, 'Buyer B')
  assert.deepEqual(current.messages, [{id:42}])
  assert.deepEqual(current.messagePagination, page([{id:42}]).pagination)
  assert.match(requests[3].url, /messages\?limit=50$/)

  requests[0].resolve(response(conversation(101,'Buyer A')))
  requests[1].resolve(response(page([{id:13}])))
  assert.equal(await oldLoad, null)
})

test('does not start duplicate loads for the same chat and cancels on unmount', async () => {
  const requests = []
  const loader = createConversationLoader((url, options) => {
    const pending = deferred()
    requests.push({ url, signal: options.signal, ...pending })
    return pending.promise
  })

  const load = loader.load('101')
  assert.equal(await loader.load('101'), null)
  assert.equal(requests.length, 2)
  loader.cancel()
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[1].signal.aborted, true)
  requests[0].resolve(response(conversation(101,'Buyer A')))
  requests[1].resolve(response(page()))
  assert.equal(await load, null)
})

test('a stale failure after a chat switch is ignored', async () => {
  const requests = []
  const loader = createConversationLoader((url, options) => {
    const pending = deferred()
    requests.push({ url, signal: options.signal, ...pending })
    return pending.promise
  })

  const oldLoad = loader.load('101')
  const currentLoad = loader.load('202')
  requests[2].resolve(response(conversation(202,'Buyer B')))
  requests[3].resolve(response(page()))
  assert.equal((await currentLoad).chatId, '202')
  requests[0].reject(new Error('old buyer network error'))
  requests[1].reject(new Error('old buyer network error'))
  assert.equal(await oldLoad, null)
})


test('HTTP200 business errors, mismatched conversation identity and malformed pages never become empty history',async()=>{
 const valid=conversation(101,'fixture'),validPage=page([{id:42}])
 const invalidPairs=[
  [{ok:false,conversation:valid.conversation},validPage],
  [conversation(202,'other'),validPage],
  [{ok:true,conversation:[]},validPage],
  [valid,{ok:false,items:[]}],
  [valid,{ok:true,items:[],pagination:{}}],
  [valid,{...validPage,items:{unexpected:true}}],
  [valid,{...validPage,items:[{id:42},{id:42}]}],
  [valid,{...validPage,pagination:{...validPage.pagination,nextAfterId:99}}],
 ]
 for(const [c,m] of invalidPairs){
  const loader=createConversationLoader(async url=>response(url.includes('/messages?')?m:c))
  await assert.rejects(loader.load('101'))
 }
})
test('current stalled initial request releases its single-flight slot on timeout and can retry',async()=>{
 let stalled=true,calls=0
 const loader=createConversationLoader(async url=>{
  calls++
  if(stalled)return new Promise(()=>{})
  return response(url.includes('/messages?')?page([{id:42}]):conversation(101,'fixture'))
 },{timeoutMs:20})
 await assert.rejects(Promise.race([loader.load('101'),new Promise((_,reject)=>setTimeout(()=>reject(Error('missing bounded timeout')),100))]),/超时/)
 stalled=false
 assert.equal((await loader.load('101')).messages[0].id,42)
 assert.equal(calls,4)
})
test('history cursor mode and monotonic IDs must agree; older/newer page contracts remain supported',()=>{
 const older={ok:true,items:[{id:1},{id:2}],pagination:{mode:'older',limit:2,hasOlder:false,hasMore:false,nextBeforeId:1,nextAfterId:2}}
 const newer={ok:true,items:[{id:8},{id:9}],pagination:{mode:'newer',limit:2,hasOlder:false,hasMore:true,nextBeforeId:null,nextAfterId:9}}
 assert.deepEqual(validateSellerMessagePage(older,{mode:'older',limit:2,cursor:3}).items,older.items)
 assert.deepEqual(validateSellerMessagePage(newer,{mode:'newer',limit:2,cursor:7}).items,newer.items)
 assert.throws(()=>validateSellerMessagePage(older,{mode:'older',limit:2,cursor:2}))
 assert.throws(()=>validateSellerMessagePage(newer,{mode:'newer',limit:2,cursor:8}))
 assert.throws(()=>validateSellerMessagePage({...newer,items:[{id:9},{id:8}]},{mode:'newer',limit:2,cursor:7}))
 assert.throws(()=>validateSellerMessagePage({...newer,pagination:{...newer.pagination,nextAfterId:10}},{mode:'newer',limit:2,cursor:7}))
})

test('confirmed read denial wins before body decode or a stalled sibling; transient errors are not denial',async()=>{
 for(const status of [401,403,404]){
  let siblingSignal
  const loader=createConversationLoader(async (url,options)=>{
   if(url.includes('/messages?'))return {ok:false,status,json:()=>new Promise(()=>{})}
   siblingSignal=options.signal
   return new Promise(()=>{})
  },{timeoutMs:100})
  await assert.rejects(loader.load('101'),error=>error.status===status)
  assert.equal(siblingSignal.aborted,true)
 }
 const loader=createConversationLoader(async url=>url.includes('/messages?')
  ?{ok:false,status:503,json:async()=>({ok:false})}:response(conversation(101,'fixture')))
 await assert.rejects(loader.load('101'),error=>![401,403,404].includes(error.status))
})
