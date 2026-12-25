import { recordSellerCleanupResult } from '../src/utils/message-request-outcome.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { clearIdempotencyKey, getOrCreateIdempotencyKey, isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fixture(fetchImpl, timedOut = false) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function sendCard(')
  const end = source.indexOf('\n\nconst nearBottom', start)
  assert.ok(start >= 0 && end > start, 'sendCard implementation must be present')
  const cancelStart=source.indexOf('function clearChoicesDebounce('),cancelEnd=source.indexOf('function scheduleChoicesSearch(',cancelStart)
  const { outputText } = ts.transpileModule(source.slice(cancelStart,cancelEnd)+source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = { value: { chatId: 'chat-44' } }
  const readOnly = { value: false }
  const cardSendOwners = { value: new Map() }
  const sendingCard = { get value(){return cardSendOwners.value.has(String(route.value.chatId || ''))} }
  const picker = { value: 'products' }
  const choices = { value: [{ id: 'product-1' }] }
  const error = { value: '' }
  const appended = []
  const beginOperation = () => ({ controller: new AbortController(), timedOut: () => timedOut, finish() {} })
  const appendMessages = messages => {appended.push(...messages);error.value=''}
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) }
  const durableKey = (chatId, action, payload) => getOrCreateIdempotencyKey(chatId, action, payload, storage)
  const clearKey = (chatId, action, payload, requestId) => clearIdempotencyKey(chatId, action, payload, requestId, storage)
  const sellerPage={current:true},pendingSendNotice={value:''},pendingCleanup={value:{ids:new Set(),overflow:false}}
  const pendingOwner={scope:'a'.repeat(64),requests:{getOrCreateIdempotencyKey:durableKey,clearIdempotencyKey:(id,action,payload,requestId)=>clearIdempotencyKey(id,action,payload,requestId,storage)}}
  const pendingIdentity={current:()=>pendingOwner,rejectResponse:()=>false}
  const controls = new Function('resetArchiveReview','recordSellerCleanupResult','pendingCleanup','pendingIdentity','pendingSendNotice','isSellerPageCurrent','route', 'readOnly', 'sendingCard', 'cardSendOwners', 'picker', 'choices', 'error',
    'beginOperation', 'appendMessages', 'fetch', 'reconcilePendingSends', 'isUncertainMessageRequest', 'uncertainMessageRequestText', 'getOrCreateIdempotencyKey', 'clearIdempotencyKey', 'isCommittedSellerMessage',
    'let readViewGeneration=0,choicesSequence=0,choicesController,choicesDebounceTimer;const choicesLoading={value:false},nextChoicePage={value:null};'+outputText+'; return {sendCard,newPicker(kind,items){choicesSequence++;picker.value=kind;choices.value=items},advanceView(){readViewGeneration++}}')(
    ()=>{},recordSellerCleanupResult,pendingCleanup,pendingIdentity,pendingSendNotice,()=>sellerPage.current, route, readOnly, sendingCard, cardSendOwners, picker, choices, error, beginOperation, appendMessages, fetchImpl, () => {},
    isUncertainMessageRequest, uncertainMessageRequestText, durableKey, clearKey, isCommittedSellerMessage,
  )
  return { ...controls, pendingCleanup, sellerPage, route, readOnly, sendingCard, picker, choices, error, appended }
}

test('card sends are single-flight while a request is pending', async () => {
  const pending = deferred()
  let calls = 0
  const view = fixture(() => { calls++; return pending.promise })
  const item = { id: 'product-1', title: '商品 A', price: '10.00', cover: '/a.png' }

  const first = view.sendCard(item)
  const second = view.sendCard(item)
 await Promise.resolve()
  assert.equal(calls, 1)
  assert.equal(view.sendingCard.value, true)

  pending.resolve({ ok: true, json: async () => ({ ok: true, message: { id: 901, sender: 'seller', type: 'product_card', content: '[商品] 商品 A', card:{koshopType:'product_card',productId:'product-1'} } }) })
  await Promise.all([first, second])

  assert.equal(view.sendingCard.value, false)
  assert.equal(view.picker.value, '')
  assert.deepEqual(view.appended, [{ id: 901, sender: 'seller', type: 'product_card', content: '[商品] 商品 A', card:{koshopType:'product_card',productId:'product-1'} }])
})

test('a failed card send releases the lock and preserves the selected card picker', async () => {
  const view = fixture(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, message: '上游发送失败' }),
  }))

  await view.sendCard({ id: 'product-1', title: '商品 A', price: '10.00' })

  assert.equal(view.sendingCard.value, false)
  assert.equal(view.picker.value, 'products')
  assert.equal(view.error.value, '上游发送失败')
})

test('a timed-out card request is reported as uncertain instead of a safe-to-retry failure', async () => {
  const view = fixture(async () => { throw new DOMException('request aborted', 'AbortError') }, true)

  await view.sendCard({ id: 'product-1', title: '商品 A', price: '10.00' })

  assert.equal(view.sendingCard.value, false)
  assert.equal(view.picker.value, 'products')
  assert.match(view.error.value, /结果尚未确认/)
  assert.match(view.error.value, /检查当前会话消息记录/)
})

test('retrying the same uncertain card send reuses its idempotency key', async () => {
  const requestIds = []
  let calls = 0
  const view = fixture(async (_url, options) => {
    requestIds.push(JSON.parse(options.body).requestId)
    calls++
    if (calls === 1) throw new DOMException('aborted', 'AbortError')
    return { ok: true, status: 200, json: async () => ({ ok: true, message: { id: 903, sender: 'seller', type: 'product_card', content: '[商品] 商品 A', card:{koshopType:'product_card',productId:'product-1'} } }) }
  }, true)
  const item = { id: 'product-1', title: '商品 A', price: '10.00', cover: '/a.png' }

  await view.sendCard(item)
  await view.sendCard(item)
  assert.equal(requestIds.length, 2)
  assert.equal(requestIds[0], requestIds[1])
})

test('malformed card acknowledgement preserves picker and reuses pending ID', async () => {
  const ids=[]
  const view=fixture(async (_url,options)=>{
    ids.push(JSON.parse(options.body).requestId)
    return {ok:true,status:200,json:async()=>({ok:true,message:ids.length===1?'invalid':{id:30,sender:'seller',type:'product_card',content:'[商品]',card:{koshopType:'product_card',productId:'product-1'}}})}
  })
  const item={id:'product-1',title:'商品 A',price:'10.00'}
  await view.sendCard(item);assert.equal(view.picker.value,'products');assert.match(view.error.value,/结果尚未确认/)
  await view.sendCard(item);assert.equal(view.picker.value,'');assert.equal(ids[0],ids[1])
})

test('a different card identity or action cannot acknowledge the selected card',async()=>{
 const ids=[],valid={id:30,sender:'seller',type:'product_card',content:'[商品] A',card:{koshopType:'product_card',productId:'product-1'}}
 const acks=[{...valid,card:{koshopType:'product_card',productId:'product-2'}},{...valid,type:'order_card',card:{koshopType:'order_card',orderId:'product-1'}},{...valid,card:null},valid]
 const view=fixture(async(_url,options)=>{ids.push(JSON.parse(options.body).requestId);return{ok:true,status:200,json:async()=>({ok:true,message:acks.shift()})}})
 const item={id:'product-1',title:'商品 A',price:'10.00'}
 for(let i=0;i<4;i++){
  await view.sendCard(item)
  if(i<3){assert.equal(view.picker.value,'products');assert.match(view.error.value,/结果尚未确认/)}
 }
 assert.equal(view.picker.value,'');assert.equal(view.appended.length,1);assert.equal(new Set(ids).size,1)
})


test('committed seller card does not close a newer picker on the same chat',async()=>{
 const pending=deferred();const view=fixture(()=>pending.promise)
 const running=view.sendCard({id:'product-1',title:'fixture',price:'1.00'})
 await Promise.resolve()
 view.newPicker('orders',[{id:'order-2'}]);view.error.value='new picker failure'
 pending.resolve({ok:true,status:200,json:async()=>({ok:true,message:{id:9,sender:'seller',type:'product_card',content:'fixture',card:{koshopType:'product_card',productId:'product-1'}}})})
 await running
 assert.equal(view.picker.value,'orders')
 assert.deepEqual(view.choices.value,[{id:'order-2'}])
 assert.equal(view.appended.length,1)
 assert.equal(view.error.value,'new picker failure')
})

test('seller card completion from earlier A view cannot append to a reopened A view',async()=>{
 const pending=deferred();const view=fixture(()=>pending.promise)
 const running=view.sendCard({id:'product-1',title:'fixture',price:'1.00'})
 await Promise.resolve()
 view.route.value={chatId:'chat-b'};view.advanceView()
 view.route.value={chatId:'chat-44'};view.advanceView();view.newPicker('orders',[{id:'order-2'}])
 pending.resolve({ok:true,status:200,json:async()=>({ok:true,message:{id:9,sender:'seller',type:'product_card',content:'fixture',card:{koshopType:'product_card',productId:'product-1'}}})})
 await running
 assert.equal(view.picker.value,'orders')
 assert.deepEqual(view.appended,[])
})

test('read-only or closed picker does not issue a card send',async()=>{
 let calls=0;const view=fixture(async()=>{calls++;throw Error('unexpected')})
 view.readOnly.value=true
 await view.sendCard({id:'product-1'})
 view.readOnly.value=false;view.newPicker('',[])
 await view.sendCard({id:'product-1'})
 assert.equal(calls,0)
})

test('new seller keyword query removes stale choices and malformed list remains inert',async()=>{
 const source=readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
 const start=source.indexOf('async function loadChoices('),end=source.indexOf('function appendMessages(',start)
 const {outputText}=ts.transpileModule(source.slice(start,end),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
 const choices={value:[{id:'old'}]},picker={value:'products'},route={value:{chatId:'chat-44'}},keyword={value:'new'},error={value:''}
 const pending=deferred()
 const fn=new Function('route','picker','keyword','choices','error','fetch','window','clearTimeout','readOnly','document','choicesLoading','let choicesController,choicesSequence=0,choicesDebounceTimer,readViewGeneration=0;const nextChoicePage={value:null};'+outputText+';return loadChoices')(
    route,picker,keyword,choices,error,()=>pending.promise,{setTimeout:()=>1},()=>{},{value:false},{hidden:false},{value:false})
 const run=fn()
 assert.deepEqual(choices.value,[],'prior keyword search must not remain clickable while loading')
 pending.resolve({ok:true,json:async()=>({ok:true,items:[null]})})
 await run
 assert.deepEqual(choices.value,[])
 assert.match(error.value,/卡片列表返回异常/)
})


function pickerSearchFixture(fetchImpl){
 const source=readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
 const start=source.indexOf('async function openPicker('),end=source.indexOf('function appendMessages(',start)
 const {outputText}=ts.transpileModule(source.slice(start,end),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
 const route={value:{chatId:'chat-44'}},picker={value:'products'},keyword={value:''},choices={value:[{id:'old'}]},error={value:''},readOnly={value:false},document={hidden:false},choicesLoading={value:false},nextChoicePage={value:null},sendingCard={value:false},more={value:false}
 const timers=new Map();let seq=0
 const window={setTimeout(fn,delay){const id=++seq;timers.set(id,{fn,delay});return id}}
 const clearTimeout=id=>timers.delete(id)
 const controls=new Function('route','picker','keyword','choices','error','fetch','window','clearTimeout','readOnly','document','choicesLoading','nextChoicePage','sendingCard','more','let choicesController,choicesSequence=0,choicesDebounceTimer,readViewGeneration=0;'+outputText+';return {loadChoices,scheduleChoicesSearch,cancelChoiceLoad,openPicker,loadMoreChoices,advanceView(){readViewGeneration++}}')(
   route,picker,keyword,choices,error,fetchImpl,window,clearTimeout,readOnly,document,choicesLoading,nextChoicePage,sendingCard,more)
 function fire(delay){const entry=[...timers].find(([,v])=>v.delay===delay);assert.ok(entry,'expected timer '+delay);timers.delete(entry[0]);entry[1].fn()}
 return {...controls,route,picker,keyword,choices,error,readOnly,document,choicesLoading,nextChoicePage,sendingCard,timers,fire}
}

test('seller product search coalesces rapid input and immediately invalidates stale choices',async()=>{
 const old=deferred(),latest=deferred(),calls=[]
 const f=pickerSearchFixture((url,options)=>{calls.push({url,signal:options.signal});return calls.length===1?old.promise:latest.promise})
 const previous=f.loadChoices()
 for(const value of ['a','ab','abc']){
  f.keyword.value=value;f.scheduleChoicesSearch()
  assert.deepEqual(f.choices.value,[])
  assert.equal(f.choicesLoading.value,true)
 }
 assert.equal(calls.length,1,'no intermediate query reaches BFF')
 assert.equal(calls[0].signal.aborted,true)
 assert.equal([...f.timers.values()].filter(t=>t.delay===250).length,1)
 old.resolve({ok:true,json:async()=>({ok:true,items:[{id:'old'}]})})
 await previous
 assert.deepEqual(f.choices.value,[])
 assert.equal(f.choicesLoading.value,true)
 f.fire(250)
 assert.equal(calls.length,2)
 assert.match(calls[1].url,/keyword=abc$/)
 latest.resolve({ok:true,json:async()=>({ok:true,items:[{id:'current'}],page:1,nextPage:null})})
 await new Promise(setImmediate)
 assert.deepEqual(f.choices.value,[{id:'current'}])
 assert.equal(f.choicesLoading.value,false)
 assert.equal(f.timers.size,0)
})

test('seller picker scheduled search cannot cross view, visibility or another picker',async()=>{
 const calls=[]
 const f=pickerSearchFixture(async url=>{calls.push(url);return {ok:true,json:async()=>({ok:true,items:[{id:'current'}],page:1,nextPage:null})}})
 f.keyword.value='old';f.scheduleChoicesSearch()
 f.route.value={chatId:'chat-45'};f.advanceView();f.fire(250)
 assert.equal(calls.length,0)
 assert.equal(f.choicesLoading.value,false)
 f.keyword.value='hidden';f.scheduleChoicesSearch();f.document.hidden=true;f.cancelChoiceLoad()
 assert.equal(f.timers.size,0)
 f.document.hidden=false;f.keyword.value='obsolete';f.scheduleChoicesSearch()
 await f.openPicker('orders')
 assert.equal(calls.length,1)
 assert.match(calls[0],/chat-45\/orders\?page=1$/)
 assert.equal(f.timers.size,0)
})

test('seller picker bounded timeout is an error, not an empty successful result',async()=>{
 const f=pickerSearchFixture((_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true})))
 const loading=f.loadChoices()
 f.fire(10000)
 await loading
 assert.equal(f.choicesLoading.value,false)
 assert.match(f.error.value,/超时/)
 assert.equal(f.timers.size,0)
})


test('seller order picker explicitly follows sparse raw pages and deduplicates previous choices',async()=>{
 const calls=[]
 const f=pickerSearchFixture(async url=>{
   calls.push(url)
   const page=Number(new URL(url,'https://fixture.invalid').searchParams.get('page'))
   return {ok:true,json:async()=>page===1?{ok:true,page:1,nextPage:2,items:[{id:'101'}]}:page===2?{ok:true,page:2,nextPage:3,items:[]}:{ok:true,page:3,nextPage:null,items:[{id:'101'},{id:'102'}]}}
 })
 await f.openPicker('orders')
 await f.loadMoreChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['101'])
 assert.equal(f.nextChoicePage.value,3)
 await f.loadMoreChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['101','102'])
 assert.equal(f.nextChoicePage.value,null)
 assert.deepEqual(calls.map(url=>new URL(url,'https://fixture.invalid').searchParams.get('page')),['1','2','3'])
})
test('seller order picker load-more preserves prior results on invalid page and discards old completion',async()=>{
 const pending=deferred();let attempts=0
 const f=pickerSearchFixture(async url=>{
   if(url.includes('/products'))return {ok:true,json:async()=>({ok:true,items:[{id:'product'}],page:1,nextPage:null})}
   const page=Number(new URL(url,'https://fixture.invalid').searchParams.get('page'))
   if(page===1)return {ok:true,json:async()=>({ok:true,page:1,nextPage:2,items:[{id:'101'}]})}
   if(++attempts===1)return {ok:true,json:async()=>({ok:true,page:2,nextPage:4,items:[{id:'102'}]})}
   return pending.promise
 })
 await f.openPicker('orders');await f.loadMoreChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['101'])
 assert.equal(f.nextChoicePage.value,2)
 assert.match(f.error.value,/分页响应异常/)
 const running=f.loadMoreChoices()
 await f.loadMoreChoices()
 assert.equal(attempts,2)
 await f.openPicker('products')
 pending.resolve({ok:true,json:async()=>({ok:true,page:2,nextPage:null,items:[{id:'102'}]})})
 await running
 assert.deepEqual(f.choices.value.map(x=>x.id),['product'])
 assert.equal(f.nextChoicePage.value,null)
 assert.equal(f.choicesLoading.value,false)
})


test('seller product picker pages retain keyword and advance through sparse active results',async()=>{
 const calls=[]
 const f=pickerSearchFixture(async url=>{
   const parsed=new URL(url,'https://fixture.invalid')
   calls.push(parsed)
   const page=Number(parsed.searchParams.get('page'))
   return {ok:true,json:async()=>page===1?{ok:true,page:1,nextPage:2,items:[]}:{ok:true,page:2,nextPage:null,items:[{id:'product-2'}]}}
 })
 f.keyword.value='desired keyword';f.scheduleChoicesSearch();f.fire(250);await new Promise(setImmediate)
 assert.deepEqual(f.choices.value,[])
 assert.equal(f.nextChoicePage.value,2)
 await f.loadMoreChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['product-2'])
 assert.equal(f.nextChoicePage.value,null)
 assert.deepEqual(calls.map(x=>[x.searchParams.get('page'),x.searchParams.get('keyword')]),[['1','desired keyword'],['2','desired keyword']])
})
test('seller keyword change invalidates the previous product page boundary before debounce',async()=>{
 const calls=[]
 const f=pickerSearchFixture(async url=>{
   calls.push(url)
   const p=new URL(url,'https://fixture.invalid')
   return {ok:true,json:async()=>({ok:true,page:Number(p.searchParams.get('page')),nextPage:2,items:[{id:'old'}]})}
 })
 await f.openPicker('products')
 assert.equal(f.nextChoicePage.value,2)
 f.keyword.value='new';f.scheduleChoicesSearch()
 assert.equal(f.nextChoicePage.value,null)
 await f.loadMoreChoices()
 assert.equal(calls.length,1)
 f.fire(250);await new Promise(setImmediate)
 assert.equal(calls.length,2)
 assert.match(calls[1],/\?page=1&keyword=new$/)
})


test('pending seller card in chat A does not block chat B, and late A completion cannot release B',async()=>{
 const a=deferred(),b=deferred(),calls=[]
 const view=fixture((url,options)=>{calls.push({url,body:JSON.parse(options.body)});return calls.length===1?a.promise:b.promise})
 const first=view.sendCard({id:'product-1',title:'A',price:'1.00'})
 await Promise.resolve()
 assert.equal(view.sendingCard.value,true)
 view.route.value={chatId:'chat-B'};view.advanceView();view.newPicker('products',[{id:'product-2'}])
 assert.equal(view.sendingCard.value,false,'A pending card must not block another conversation')
 const second=view.sendCard({id:'product-2',title:'B',price:'2.00'})
 await Promise.resolve()
 assert.equal(calls.length,2)
 assert.equal(view.sendingCard.value,true)
 a.resolve({ok:true,status:200,json:async()=>({ok:true,message:{id:11,sender:'seller',type:'product_card',content:'A',card:{koshopType:'product_card',productId:'product-1'}}})})
 await first
 assert.equal(view.sendingCard.value,true,'Old A finally must not release B')
 assert.deepEqual(view.appended,[])
 assert.equal(view.picker.value,'products')
 b.resolve({ok:true,status:200,json:async()=>({ok:true,message:{id:12,sender:'seller',type:'product_card',content:'B',card:{koshopType:'product_card',productId:'product-2'}}})})
 await second
 assert.equal(view.sendingCard.value,false)
 assert.deepEqual(view.appended.map(x=>x.id),[12])
 assert.equal(view.picker.value,'')
})

test('reopening chat A still prevents a duplicate attempt while A is unresolved',async()=>{
 const pending=deferred(),ids=[]
 const view=fixture(async(_url,options)=>{ids.push(JSON.parse(options.body).requestId);if(ids.length===1)return pending.promise
   return {ok:true,status:200,json:async()=>({ok:true,message:{id:22,sender:'seller',type:'product_card',content:'A',card:{koshopType:'product_card',productId:'product-1'}}})}
 })
 const item={id:'product-1',title:'A',price:'1.00'}
 const first=view.sendCard(item)
 await Promise.resolve()
 view.route.value={chatId:'chat-B'};view.advanceView()
 view.route.value={chatId:'chat-44'};view.advanceView();view.newPicker('products',[item])
 assert.equal(view.sendingCard.value,true)
 await view.sendCard(item)
 assert.equal(ids.length,1,'An unresolved same-conversation attempt stays single-flight')
 pending.resolve({ok:true,status:200,json:async()=>({ok:true,message:{id:21,sender:'seller',type:'product_card',content:'A',card:{koshopType:'product_card',productId:'product-1'}}})})
 await first
 assert.equal(view.sendingCard.value,false)
 assert.deepEqual(view.appended,[])
 await view.sendCard(item)
 assert.equal(ids.length,2)
 assert.notEqual(ids[0],ids[1],'A later intentional send after success gets a fresh request ID')
})

test('definite failure from replaced picker cannot overwrite newer picker error',async()=>{
 const pending=deferred()
 const view=fixture(()=>pending.promise)
 const running=view.sendCard({id:'product-1',title:'A',price:'1.00'})
 await Promise.resolve()
 view.newPicker('orders',[{id:'order-new'}]);view.error.value='new picker error'
 pending.resolve({ok:false,status:422,json:async()=>({ok:false,message:'old card rejected'})})
 await running
 assert.equal(view.error.value,'new picker error')
 assert.equal(view.picker.value,'orders')
 assert.equal(view.sendingCard.value,false)
})

test('409 processing response preserves exact card send ID and picker until confirmed',async()=>{
 const ids=[],item={id:'product-1',title:'商品 A',price:'10.00'}
 const view=fixture(async(_url,options)=>{
  ids.push(JSON.parse(options.body).requestId)
  if(ids.length===1)return {ok:false,status:409,json:async()=>({ok:false,message:'相同发送请求仍在处理中'})}
  return {ok:true,status:200,json:async()=>({ok:true,message:{id:30,sender:'seller',type:'product_card',content:'[商品] A',card:{koshopType:'product_card',productId:'product-1'}}})}
 })
 await view.sendCard(item);assert.equal(view.picker.value,'products');assert.match(view.error.value,/结果尚未确认/)
 await view.sendCard(item);assert.equal(view.picker.value,'');assert.equal(ids[0],ids[1])
})


test('seller card physical request carries the captured verified pending scope',async()=>{
 let calls=0
 const view=fixture(async(_url,init)=>{
  calls++;assert.equal(init.headers['x-koshop-seller-pending-scope'],'a'.repeat(64))
  return {ok:false,status:409,json:async()=>({ok:false,message:'synthetic uncertain'})}
 })
 await view.sendCard({id:'fixture-product',title:'synthetic',price:'1.00'})
 assert.equal(calls,1)
})
