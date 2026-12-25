import { createSellerTextDraftReceipts } from '../src/utils/seller-text-draft-receipts.mjs'
import { createSellerPendingTabLease } from '../src/utils/seller-pending-tab-lease.mjs'
import { recordSellerCleanupResult } from '../src/utils/message-request-outcome.mjs'
import { createSellerVerifiedPendingIdentity } from '../src/utils/seller-verified-pending-identity.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { clearIdempotencyKey, getOrCreateIdempotencyKey, isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'

function fixture(fetchImpl, timedOut = false, keyFactory = null, identityFactory = null) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function send(')
  const end = source.indexOf('async function upload(', start)
  assert.ok(start >= 0 && end > start, 'send implementation must be present')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = { value: { chatId: 'chat-a' } }
  const readOnly={value:false}
  const error = { value: '' }
  const outcomes = []
  const operation = { controller: new AbortController(), timedOut: () => timedOut, finish() {} }
  const storage = { values: new Map(), get length() { return this.values.size }, key(i) { return [...this.values.keys()][i] ?? null }, getItem(k) { return this.values.get(k) ?? null }, setItem(k, v) { this.values.set(k, v) }, removeItem(k) { this.values.delete(k) } }
  const durableKey = keyFactory || ((chatId, action, payload) => getOrCreateIdempotencyKey(chatId, action, payload, storage))
  const beginOperation = () => operation
  const appended=[]
  const appendMessages = records => appended.push(...records)
  const sellerPage={current:true},pendingSendNotice={value:''},pendingCleanup={value:{ids:new Set(),overflow:false}}
  let archiveResetCount=0
  const owner={scope:'a'.repeat(64),requests:{getOrCreateIdempotencyKey:durableKey,clearIdempotencyKey:(id,action,payload,requestId)=>clearIdempotencyKey(id,action,payload,requestId,storage)}}
  const pendingIdentity=identityFactory?identityFactory(storage,()=>sellerPage.current):{current:()=>owner,rejectResponse:()=>false}
  const sellerTextDrafts=createSellerTextDraftReceipts()
  const controls = new Function('sellerTextDrafts','settleSellerTextDraft','resetArchiveReview','recordSellerCleanupResult','pendingCleanup','pendingIdentity','pendingSendNotice','isSellerPageCurrent','route', 'readOnly', 'error', 'beginOperation', 'appendMessages', 'fetch',
    'isUncertainMessageRequest', 'uncertainMessageRequestText', 'getOrCreateIdempotencyKey', 'reconcilePendingSends', 'clearIdempotencyKey', 'isCommittedSellerMessage',
    'let readViewGeneration=0;'+outputText + '; return {send,advanceView(){readViewGeneration++}}')(
    sellerTextDrafts,(id,scope,requestId,content)=>sellerTextDrafts.settle(id,scope,requestId,content,''),()=>{archiveResetCount++},recordSellerCleanupResult,pendingCleanup,pendingIdentity,pendingSendNotice,()=>sellerPage.current, route, readOnly,error, beginOperation, appendMessages, fetchImpl,
    isUncertainMessageRequest, uncertainMessageRequestText, durableKey, () => {}, (id, action, payload, requestId) => clearIdempotencyKey(id, action, payload, requestId, storage), isCommittedSellerMessage,
  )
  return { ...controls, archiveResetCount:()=>archiveResetCount, pendingCleanup, sellerPage,pendingSendNotice,pendingIdentity,storage, route, readOnly,error, outcomes,appended }
}

test('a client timeout retains the draft and clearly warns that send outcome is unknown', async () => {
  const view = fixture(async () => { throw new DOMException('aborted', 'AbortError') }, true)
  await view.send('保留的回复', success => view.outcomes.push(success))
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /发送结果尚未确认/)
  assert.match(view.error.value, /检查当前会话消息记录/)
})

test('an upstream 504 is not presented as a definitive message rejection', async () => {
  const view = fixture(async () => ({
    ok: false,
    status: 504,
    json: async () => ({ ok: false, message: '上游客服服务响应超时' }),
  }))
  await view.send('保留的回复', success => view.outcomes.push(success))
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /发送结果尚未确认/)
})

test('a 2xx response without the API success flag is treated as uncertain', async () => {
  const view = fixture(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: 'response body missing the success flag' }),
  }))
  await view.send('保留的回复', success => view.outcomes.push(success))
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /发送结果尚未确认/)
})

test('a definitive 4xx rejection keeps its server error and a route-change abort stays silent', async () => {
  const rejected = fixture(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, message: '消息内容不能为空' }),
  }))
  await rejected.send(' ', success => rejected.outcomes.push(success))
  assert.equal(rejected.error.value, '消息内容不能为空')

  let rejectRequest
  const switched = fixture(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
  const pending = switched.send('旧会话回复', success => switched.outcomes.push(success))
 await Promise.resolve()
  switched.route.value = { chatId: 'chat-b' }
  rejectRequest(new DOMException('route changed', 'AbortError'))
  await pending
  assert.equal(switched.error.value, '')
  assert.deepEqual(switched.outcomes, [false])
})

test('retrying the same timed-out text send reuses its idempotency key', async () => {
  const requestIds = []
  let calls = 0
  const view = fixture(async (_url, options) => {
    const payload = JSON.parse(options.body)
    requestIds.push(payload.requestId)
    calls++
    if (calls === 1) throw new DOMException('aborted', 'AbortError')
    return { ok: true, status: 200, json: async () => ({ ok: true, message: { id: 901, sender: 'seller', type: 'text', content: '同一条回复' } }) }
  }, true)

  await view.send('同一条回复', () => {})
  await view.send('同一条回复', () => {})
  assert.equal(requestIds.length, 2)
  assert.equal(requestIds[0], requestIds[1])
})


test('send is not submitted when a durable request ID cannot be persisted', async () => {
  let networkCalls = 0
  const view = fixture(async () => { networkCalls++; throw new Error('network must not be called') }, false, () => {
    const error = new Error('无法持久保存发送请求编号，消息尚未发送。')
    error.code = 'IDEMPOTENCY_STORAGE_UNAVAILABLE'
    throw error
  })
  await view.send('必须保留的消息', success => view.outcomes.push(success))
  assert.equal(networkCalls, 0)
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /消息尚未发送/)
})

test('malformed HTTP200 success message retains text draft and the same send ID', async () => {
  const ids=[]
  const view=fixture(async (_url, options)=>{
    ids.push(JSON.parse(options.body).requestId)
    return {ok:true,status:200,json:async()=>({ok:true,message: ids.length===1 ? {id:9} : {id:9,sender:'seller',type:'text',content:'synthetic'}})}
  })
  await view.send('synthetic',ok=>view.outcomes.push(ok))
  assert.deepEqual(view.outcomes,[false])
  assert.match(view.error.value,/发送结果尚未确认/)
  await view.send('synthetic',ok=>view.outcomes.push(ok))
  assert.deepEqual(view.outcomes,[false,true])
  assert.equal(ids[0],ids[1])
})

test('HTTP rejection contradicting explicit success is not treated as safe-to-retry', async () => {
  const ids=[]
  const view=fixture(async (_url,options)=>{
    ids.push(JSON.parse(options.body).requestId)
    return {ok:ids.length!==1,status:ids.length===1?403:200,json:async()=>({ok:true,message:{id:9,sender:'seller',type:'text',content:'synthetic'}})}
  })
  await view.send('synthetic',ok=>view.outcomes.push(ok))
  assert.deepEqual(view.outcomes,[false]);assert.match(view.error.value,/发送结果尚未确认/)
  await view.send('synthetic',ok=>view.outcomes.push(ok))
  assert.deepEqual(view.outcomes,[false,true]);assert.equal(ids[0],ids[1])
})

test('a valid-looking acknowledgement of another text or action cannot clear the pending send',async()=>{
 const ids=[],acks=[{id:1,sender:'seller',type:'text',content:'different'},{id:2,sender:'seller',type:'image',content:'synthetic'},{id:3,sender:'seller',type:'text',content:'synthetic'}]
 const view=fixture(async(_url,options)=>{ids.push(JSON.parse(options.body).requestId);return{ok:true,status:200,json:async()=>({ok:true,message:acks.shift()})}})
 for(let i=0;i<3;i++)await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.deepEqual(view.outcomes,[false,false,true])
 assert.equal(new Set(ids).size,1)
})


test('committed text response from earlier A view cannot complete the reopened A composer',async()=>{
 let finish
 const view=fixture(()=>new Promise(resolve=>finish=resolve))
 const running=view.send('fixture',ok=>view.outcomes.push(ok))
 await Promise.resolve()
 view.route.value={chatId:'chat-b'};view.advanceView()
 view.route.value={chatId:'chat-a'};view.advanceView()
 finish({ok:true,status:200,json:async()=>({ok:true,message:{id:9,sender:'seller',type:'text',content:'fixture'}})})
 await running
 assert.deepEqual(view.outcomes,[false])
 assert.deepEqual(view.appended,[])
})

test('read-only history cannot dispatch text from an old composer',async()=>{
 let calls=0;const view=fixture(async()=>{calls++;throw Error('unexpected')})
 view.readOnly.value=true
 await view.send('fixture',ok=>view.outcomes.push(ok))
 assert.equal(calls,0);assert.deepEqual(view.outcomes,[false])
})

test('409 processing response keeps the original physical request ID for reconciliation',async()=>{
 const ids=[]
 const view=fixture(async (_url,options)=>{
  ids.push(JSON.parse(options.body).requestId)
  if(ids.length===1)return {ok:false,status:409,json:async()=>({ok:false,message:'相同发送请求仍在处理中'})}
  return {ok:true,status:200,json:async()=>({ok:true,message:{id:9,sender:'seller',type:'text',content:'synthetic'}})}
 })
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.equal(view.error.value,uncertainMessageRequestText('发送'))
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.deepEqual(view.outcomes,[false,true])
 assert.equal(ids[0],ids[1])
})

test('status-only pending identity blocks new dispatch and retains the original user-facing reason',async()=>{
 let calls=0
 const view=fixture(async()=>{calls++;throw Error('must not send')},false,()=>{
  const e=new Error('系统时间发生回退，上一条发送尚未确认，本次未发送。')
  e.code='IDEMPOTENCY_STATUS_REQUIRED';throw e
 })
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.equal(calls,0)
 assert.deepEqual(view.outcomes,[false])
 assert.match(view.error.value,/系统时间发生回退/)
})


test('a same-route account switch after response dispatch cannot append or clear the new seller composer',async()=>{
 let finish
 const view=fixture(()=>new Promise(resolve=>{finish=resolve}))
 const sending=view.send('old seller reply',success=>view.outcomes.push(success))
 await Promise.resolve()
 view.sellerPage.current=false
 finish({status:200,ok:true,json:async()=>({ok:true,message:{id:7,sender:'seller',type:'text',content:'old seller reply'}})})
 await sending
 assert.deepEqual(view.outcomes,[false])
 assert.deepEqual(view.appended,[])
})


test('actual text path waits for verified server scope and passes the exact proof before allocation/dispatch',async()=>{
 let release,requests=0
 const view=fixture(async (_url,init)=>{
  requests++
  assert.equal(init.headers['x-koshop-seller-pending-scope'],'b'.repeat(64))
  return {ok:true,status:200,json:async()=>({ok:true,message:{id:9,type:'text',sender:'seller',content:'synthetic'}})}
 },false,null,(storage,current)=>createSellerVerifiedPendingIdentity(current,()=>new Promise(resolve=>{release=resolve}),storage,'synthetic-tab'))
 const send=view.send('synthetic',success=>view.outcomes.push(success))
 assert.equal(requests,0);assert.equal(view.storage.values.size,0)
 release({ok:true,json:async()=>({ok:true,scope:'b'.repeat(64)})});await send
 assert.equal(requests,1);assert.deepEqual(view.outcomes,[true]);assert.equal(view.storage.values.size,0)
})

test('missing scope API or account switch during cold verification never allocates a username fallback or sends',async()=>{
 for(const switched of [false,true]){
  let release,requests=0
  const view=fixture(async()=>{requests++;throw Error('unexpected dispatch')},false,null,(storage,current)=>createSellerVerifiedPendingIdentity(current,()=>new Promise(resolve=>{release=resolve}),storage,'synthetic-tab'))
  const pending=view.send('synthetic',ok=>view.outcomes.push(ok))
  if(switched)view.sellerPage.current=false
  release({ok:switched,json:async()=>({ok:switched,scope:switched?'b'.repeat(64):undefined})});await pending
  assert.equal(requests,0);assert.equal(view.storage.values.size,0);assert.deepEqual(view.outcomes,[false])
 }
})

test('scope mismatch from actual BFF response retains exact durable old ID and prevents implicit replacement',async()=>{
 let calls=0
 const view=fixture(async(_url,init)=>{
  calls++;assert.equal(init.headers['x-koshop-seller-pending-scope'],'b'.repeat(64))
  return {ok:false,status:409,headers:new Headers({'x-koshop-seller-pending-scope-changed':'1'}),json:async()=>({ok:false,message:'identity changed'})}
 },false,null,(storage,current)=>createSellerVerifiedPendingIdentity(current,async()=>({ok:true,json:async()=>({ok:true,scope:'b'.repeat(64)})}),storage,'synthetic-tab'))
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 const snapshot=new Map(view.storage.values)
 assert.equal(snapshot.size,1)
 assert.match(view.pendingSendNotice.value,/发送身份已变更/)
 assert.equal(view.archiveResetCount(),1)
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.equal(calls,1);assert.deepEqual(view.storage.values,snapshot);assert.deepEqual(view.outcomes,[false,false])
})

test('actual confirmed send preserves visible result but warns when local deletion fails and blocks a second dispatch',async()=>{
 let requests=0
 const view=fixture(async(_url,init)=>{
  requests++;assert.ok(JSON.parse(init.body).requestId)
  return {ok:true,status:200,json:async()=>({ok:true,message:{id:99,type:'text',sender:'seller',content:'synthetic'}})}
 },false,null,(storage,current)=>{
  storage.removeItem=()=>{}
  return createSellerVerifiedPendingIdentity(current,async()=>({ok:true,json:async()=>({ok:true,scope:'b'.repeat(64)})}),storage,'synthetic-tab')
 })
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.deepEqual(view.outcomes,[true])
 assert.equal(view.appended.length,1)
 const [saved]=view.storage.values.values(),record=JSON.parse(saved)
 assert.equal(record.terminalKnown,true)
 assert.equal(view.pendingCleanup.value.ids.has(record.requestId),true)
 await view.send('synthetic',ok=>view.outcomes.push(ok))
 assert.deepEqual(view.outcomes,[true,false]);assert.equal(requests,1)
 assert.match(view.error.value,/最终回执.*未重发/)
 assert.equal(view.storage.length,1)
})


test('actual seller composer cannot dispatch from a duplicated live tab lease',async()=>{
 const held=new Set()
 const locks={async request(name,_opts,cb){if(held.has(name))return cb(null);held.add(name);try{return await cb({name})}finally{held.delete(name)}}}
 const original=createSellerPendingTabLease(()=> 'cloned-tab',locks)
 const duplicate=createSellerPendingTabLease(()=> 'cloned-tab',locks)
 await original.ensure()
 let network=0,authority=0
 const view=fixture(async()=>{network++;throw Error('must not send')},false,null,(storage,current)=>createSellerVerifiedPendingIdentity(current,async()=>{authority++;return {ok:true,json:async()=>({ok:true,scope:'b'.repeat(64)})}},storage,undefined,duplicate))
 try{
  await view.send('synthetic',ok=>view.outcomes.push(ok))
  assert.equal(authority,0);assert.equal(network,0);assert.equal(view.storage.length,0)
  assert.deepEqual(view.outcomes,[false]);assert.match(view.error.value,/另一个页面/)
 }finally{original.release();duplicate.release()}
})

test('a committed response arriving after releasing the document lease cannot clear pending state now available to another document',async()=>{
 const locks={async request(name,_opts,cb){return cb({name})}}
 const lease=createSellerPendingTabLease(()=> 'lease-tab',locks)
 let done,started
 const arrived=new Promise(resolve=>{started=resolve})
 const view=fixture(()=>new Promise(resolve=>{done=resolve;started()}),false,null,(storage,current)=>createSellerVerifiedPendingIdentity(current,async()=>({ok:true,json:async()=>({ok:true,scope:'b'.repeat(64)})}),storage,undefined,lease))
 const sending=view.send('synthetic',ok=>view.outcomes.push(ok));await arrived
 const before=new Map(view.storage.values);assert.equal(before.size,1)
 lease.release()
 done({ok:true,status:200,json:async()=>({ok:true,message:{id:99,type:'text',sender:'seller',content:'synthetic'}})})
 await sending
 assert.deepEqual(view.storage.values,before);assert.deepEqual(view.outcomes,[false]);assert.deepEqual(view.appended,[])
})

