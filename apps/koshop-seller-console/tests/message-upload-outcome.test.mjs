import { recordSellerCleanupResult } from '../src/utils/message-request-outcome.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { assertSellerSourceFile, assertSellerPreparedFile, sha256SellerChatFile } from '../src/utils/sellerChatFileHash.mjs'
import { bindSellerVerifiedPendingRequests, clearIdempotencyKey, getOrCreateIdempotencyKey, isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'

function fixture(fetchImpl, timedOut = false,compressImpl = async file => file, hashImpl = async () => 'c'.repeat(64), stable = false) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function upload(')
  const end = source.indexOf('function stopReads()', start)
  assert.ok(start >= 0 && end > start, 'upload implementation must be present')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = { value: { chatId: 'chat-a' } }
  const readOnly={value:false}
  const error = { value: '' }
  const operation = { controller: new AbortController(), timedOut: () => timedOut, finish() {} }
  const storage = { values: new Map(), get length() { return this.values.size }, key(i) { return [...this.values.keys()][i] ?? null }, getItem(k) { return this.values.get(k) ?? null }, setItem(k, v) { this.values.set(k, v) }, removeItem(k) { this.values.delete(k) } }
  const durableKey = (chatId, action, payload) => getOrCreateIdempotencyKey(chatId, action, payload, storage)
  const beginOperation = () => operation
  const appended=[]
  const appendMessages = records=>appended.push(...records)
  const sellerPage={current:true},pendingSendNotice={value:''},pendingCleanup={value:{ids:new Set(),overflow:false}}
  const pendingOwner={scope:'a'.repeat(64),requests:stable?bindSellerVerifiedPendingRequests('a'.repeat(64),()=>sellerPage.current,storage,'fixture-tab'):{getOrCreateIdempotencyKey:durableKey,clearIdempotencyKey:(id,action,payload,requestId)=>clearIdempotencyKey(id,action,payload,requestId,storage)}}
  const pendingIdentity={current:()=>pendingOwner,rejectResponse:()=>false}
  const controls = new Function('assertSellerSourceFile','assertSellerPreparedFile','sha256SellerChatFile','resetArchiveReview','recordSellerCleanupResult','pendingCleanup','pendingIdentity','pendingSendNotice','isSellerPageCurrent','route', 'readOnly', 'error', 'beginOperation', 'appendMessages', 'fetch',
    'isUncertainMessageRequest', 'uncertainMessageRequestText', 'getOrCreateIdempotencyKey', 'clearIdempotencyKey', 'isImage', 'isVideo',
    'compressImage', 'getVideoThumbnail', 'FormData', 'reconcilePendingSends', 'isCommittedSellerMessage', 'let readViewGeneration=0;'+outputText + '; return {upload,advanceView(){readViewGeneration++}}')(
    assertSellerSourceFile,assertSellerPreparedFile,hashImpl,()=>{},recordSellerCleanupResult,pendingCleanup,pendingIdentity,pendingSendNotice,()=>sellerPage.current, route, readOnly,error, beginOperation, appendMessages, fetchImpl,
    isUncertainMessageRequest, uncertainMessageRequestText, durableKey, (id, action, payload, requestId) => clearIdempotencyKey(id, action, payload, requestId, storage),
    file => file.name.endsWith('.png'), file=>file.name.endsWith('.mp4'),
    compressImpl, async () => null, class FormDataFixture { constructor() { this.values = new Map() } append(key, value) { this.values.set(key, value) } get(key) { return this.values.get(key) } }, () => {}, isCommittedSellerMessage,
  )
  return { ...controls, pendingOwner, sellerPage, route, readOnly,error,appended,storage,operation }
}

test('a timed-out image upload reports an uncertain result and always releases the composer', async () => {
  let done = 0
  const view = fixture(async () => { throw new DOMException('aborted', 'AbortError') }, true)
  await view.upload({ name: 'buyer-proof.png', size: 1234, lastModified: 77 }, () => done++)
  assert.equal(done, 1)
  assert.match(view.error.value, /图片上传结果尚未确认/)
  assert.match(view.error.value, /如果已出现，请勿重发/)
})

test('a route-change abort during upload does not show a false timeout warning', async () => {
  let done = 0
  let rejectRequest
  const view = fixture(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
  const pending = view.upload({ name: 'buyer-proof.png', size: 1234, lastModified: 77 }, () => done++)
  await new Promise(setImmediate)
  assert.equal(typeof rejectRequest, 'function')
  view.route.value = { chatId: 'chat-b' }
  rejectRequest(new DOMException('route changed', 'AbortError'))
  await pending
  assert.equal(done, 1)
  assert.doesNotMatch(view.error.value, /结果尚未确认/)
})

test('retrying the same timed-out media upload reuses its idempotency key', async () => {
  const requestIds = []
  let calls = 0
  const view = fixture(async (_url, options) => {
    requestIds.push(options.body.get('requestId'))
    calls++
    if (calls === 1) throw new DOMException('aborted', 'AbortError')
    return { ok: true, status: 200, json: async () => ({ ok: true, message: { id: 902, sender: 'seller', type: 'image', content: '[图片]', url:'/fixture.png',fileName:'buyer-proof.png',size:1234 } }) }
  }, true)
  await view.upload({ name: 'buyer-proof.png', size: 1234, lastModified: 77 }, () => {})
  await view.upload({ name: 'buyer-proof.png', size: 1234, lastModified: 77 }, () => {})
  assert.equal(requestIds.length, 2)
  assert.equal(requestIds[0], requestIds[1])
})

test('missing upload message on HTTP200 keeps pending ID and reports uncertainty', async () => {
  const ids=[];let done=0
  const view=fixture(async (_url, options)=>{
    ids.push(options.body.get('requestId'))
    return {ok:true,status:200,json:async()=>ids.length===1?{ok:true}:{ok:true,message:{id:20,sender:'seller',type:'image',content:'[图片]',url:'/fixture.png',fileName:'buyer-proof.png',size:1234}}}
  })
  const file={name:'buyer-proof.png',size:1234,lastModified:77}
  await view.upload(file,()=>done++)
  assert.match(view.error.value,/图片上传结果尚未确认/)
  await view.upload(file,()=>done++)
  assert.equal(done,2);assert.equal(ids[0],ids[1])
})

test('another uploaded file or action does not clear the original upload ID',async()=>{
 const file={name:'buyer-proof.png',size:1234,lastModified:77},ids=[]
 const valid={id:20,sender:'seller',type:'image',content:'图片',fileName:file.name,size:file.size,url:'/fixture.png'}
 const acks=[{...valid,fileName:'different.png'},{...valid,size:99},{...valid,type:'video'},{...valid,url:''},valid]
 const view=fixture(async(_url,options)=>{ids.push(options.body.get('requestId'));return{ok:true,status:200,json:async()=>({ok:true,message:acks.shift()})}})
 for(let i=0;i<5;i++){
  await view.upload(file,()=>{})
  if(i<4)assert.match(view.error.value,/结果尚未确认/)
 }
 assert.equal(new Set(ids).size,1)
 assert.equal(view.error.value,'')
})


test('unsafe media URL cannot acknowledge otherwise matching seller upload; same pending ID remains',async()=>{
 const file={name:'buyer-proof.png',size:1234,lastModified:77},ids=[]
 const valid={id:20,sender:'seller',type:'image',content:'图片',fileName:file.name,size:file.size,url:'/fixture.png'}
 const acks=['javascript:fixture','//external.invalid/media','https://fixture:fixture@external.invalid/media','/\\external.invalid/media'].map(url=>({...valid,url})).concat(valid)
 const view=fixture(async(_url,options)=>{ids.push(options.body.get('requestId'));return{ok:true,status:200,json:async()=>({ok:true,message:acks.shift()})}})
 for(let i=0;i<5;i++){
  await view.upload(file,()=>{})
  if(i<4)assert.match(view.error.value,/结果尚未确认/)
 }
 assert.equal(new Set(ids).size,1)
 assert.equal(view.error.value,'')
})


test('media preparation for an earlier A view cannot dispatch after A→B→A',async()=>{
 let calls=0,done=0
 const view=fixture(async()=>{calls++;throw Error('unexpected')})
 const running=view.upload({name:'buyer-proof.png',size:1234,lastModified:77},()=>done++)
 view.route.value={chatId:'chat-b'};view.advanceView()
 view.route.value={chatId:'chat-a'};view.advanceView()
 await running
 assert.equal(calls,0);assert.equal(done,1)
 assert.deepEqual(view.appended,[])
})

test('media acknowledgement from earlier A view cannot update reopened A',async()=>{
 let resolve,done=0
 const view=fixture(()=>new Promise(r=>resolve=r))
 const running=view.upload({name:'buyer-proof.png',size:1234,lastModified:77},()=>done++)
 await new Promise(setImmediate)
 view.route.value={chatId:'chat-b'};view.advanceView()
 view.route.value={chatId:'chat-a'};view.advanceView();view.error.value='new view status'
 resolve({ok:true,status:200,json:async()=>({ok:true,message:{id:9,sender:'seller',type:'image',content:'fixture',url:'/fixture.png',fileName:'buyer-proof.png',size:1234}})})
 await running
 assert.deepEqual(view.appended,[]);assert.equal(view.error.value,'new view status');assert.equal(done,1)
})


test('pre-dispatch media preparation timeout releases the composer and allocates no new request ID',async()=>{
 let dispatched=0,done=0,signal
 const view=fixture(async()=>{dispatched++;throw Error('unexpected fetch')},false,async(_file,s)=>{
  signal=s;throw new DOMException('media preparation deadline','TimeoutError')
 })
 await view.upload({name:'fixture.png',size:1000,lastModified:1},()=>done++)
 assert.equal(signal,view.operation.controller.signal)
 assert.equal(dispatched,0)
 assert.equal(view.storage.length,0)
 assert.equal(done,1)
 assert.match(view.error.value,/本次文件尚未提交/)
 assert.doesNotMatch(view.error.value,/结果尚未确认/)
})

test('a previous uncertain media ID is retained when a later attempt fails during preparation',async()=>{
 const ids=[];let preparations=0
 const view=fixture(async(_url,options)=>{
  ids.push(options.body.get('requestId'))
  if(ids.length===1)throw new DOMException('first upload timed out','AbortError')
  return {ok:true,status:200,json:async()=>({ok:true,message:{id:20,sender:'seller',type:'image',content:'fixture',url:'/fixture.png',fileName:'fixture.png',size:1234}})}
 },false,async file=>{
  if(++preparations===2)throw new DOMException('preparation deadline','TimeoutError')
  return file
 })
 const file={name:'fixture.png',size:1234,lastModified:88}
 await view.upload(file,()=>{})
 const rows=[...view.storage.values.entries()]
 await view.upload(file,()=>{})
 assert.deepEqual([...view.storage.values.entries()],rows)
 assert.equal(ids.length,1)
 await view.upload(file,()=>{})
 assert.deepEqual(ids,[ids[0],ids[0]])
})

test('409 processing acknowledgement retains the exact upload identity',async()=>{
 const ids=[],file={name:'buyer-proof.png',size:1234,lastModified:77}
 const view=fixture(async(_url,options)=>{
  ids.push(options.body.get('requestId'))
  if(ids.length===1)return {ok:false,status:409,json:async()=>({ok:false,message:'相同发送请求仍在处理中'})}
  return {ok:true,status:200,json:async()=>({ok:true,message:{id:20,sender:'seller',type:'image',content:'[图片]',url:'/fixture.png',fileName:file.name,size:file.size}})}
 })
 let finished=0
 await view.upload(file,()=>finished++)
 assert.match(view.error.value,/结果尚未确认/)
 await view.upload(file,()=>finished++)
 assert.equal(finished,2);assert.equal(ids[0],ids[1])
})

test('clock rollback during media retry blocks physical upload without erasing old key',async()=>{
 const file={name:'buyer-proof.png',size:1234,lastModified:77}
 let calls=0,finished=0
 const view=fixture(async()=>{calls++;throw Error('must not send')})
 const request={type:'image',name:file.name,size:file.size,lastModified:file.lastModified,sourceFileHash:'c'.repeat(64)}
 const original=getOrCreateIdempotencyKey('chat-a','media',request,view.storage,Date.now()+100000,()=> 'synthetic-upload-old-id')
 await view.upload(file,()=>finished++)
 assert.equal(calls,0);assert.equal(finished,1)
 assert.match(view.error.value,/系统时间发生回退/)
 assert.equal(JSON.parse([...view.storage.values.values()][0]).requestId,original)
})


test('seller switch during media preparation never dispatches the old file',async()=>{
 let resolve,requests=0,done=0
 const view=fixture(async()=>{requests++;throw Error('unexpected dispatch')},false,()=>new Promise(r=>{resolve=r}))
 const file={name:'synthetic.png',size:5,lastModified:1}
 const pending=view.upload(file,()=>done++)
 view.sellerPage.current=false;resolve(file);await pending
 assert.equal(requests,0);assert.equal(done,1)
 assert.equal(view.storage.values.size,0)
})


test('seller media physical request carries verified pending scope without changing multipart body',async()=>{
 let calls=0
 const view=fixture(async(_url,init)=>{
  calls++;assert.equal(init.headers['x-koshop-seller-pending-scope'],'a'.repeat(64))
  assert.ok(init.body.get('requestId'))
  return {ok:false,status:409,json:async()=>({ok:false,message:'synthetic uncertain'})}
 })
 await view.upload({name:'synthetic.png',size:5,lastModified:1},()=>{})
 assert.equal(calls,1)
})


// Real Blob bytes are read through the same event-driven FileReader contract
// as the browser, while this isolated fixture controls native completion.
class BlobReader extends EventTarget {
 readyState=0
 result=null
 readAsArrayBuffer(file){
  this.readyState=1
  file.arrayBuffer().then(bytes=>{if(this.readyState!==1)return;this.result=bytes;this.readyState=2;this.dispatchEvent(new Event('load'))},
   ()=>{if(this.readyState!==1)return;this.readyState=2;this.dispatchEvent(new Event('error'))})
 }
 abort(){this.readyState=2;this.dispatchEvent(new Event('abort'))}
}
const realHash=(file,signal)=>sha256SellerChatFile(file,signal,{createReader:()=>new BlobReader()})

test('actual upload path separates different source bytes even when name size and mtime match; identical bytes retry same ID',async()=>{
 const fileA=new File([new Uint8Array([1,2,3])],'same.png',{type:'image/png',lastModified:77})
 const fileB=new File([new Uint8Array([1,2,4])],'same.png',{type:'image/png',lastModified:77})
 const ids=[]
 const view=fixture(async(_url,init)=>{
  ids.push(init.body.get('requestId'))
  return {ok:false,status:409,json:async()=>({ok:false,message:'synthetic pending'})}
 },false,async f=>f,realHash,true)
 await view.upload(fileA,()=>{});await view.upload(fileB,()=>{});await view.upload(fileA,()=>{})
 assert.equal(ids.length,3)
 assert.notEqual(ids[0],ids[1])
 assert.equal(ids[0],ids[2])
 assert.equal(view.storage.length,2)
})

test('old metadata-only pending ID blocks a new content-bound media reservation until exact status verification',async()=>{
 const file=new File([new Uint8Array([1,2,3])],'same.png',{type:'image/png',lastModified:77})
 let calls=0
 const view=fixture(async()=>{calls++;throw Error('must not dispatch')},false,async f=>f,realHash,true)
 const prior=await view.pendingOwner.requests.getOrCreateIdempotencyKey('chat-a','media',{type:'image',name:file.name,size:file.size,lastModified:file.lastModified},Date.now(),()=> 'old-metadata-id')
 const snapshot=new Map(view.storage.values)
 await view.upload(file,()=>{})
 assert.equal(calls,0)
 assert.deepEqual(view.storage.values,snapshot)
 assert.match(view.error.value,/尚不能核实完整发送内容/)
 assert.equal(view.pendingOwner.requests.listPendingIdempotencyKeys('chat-a')[0].requestId,prior)
})

test('source cap and prepared image cap reject before digest, pending allocation or network',async()=>{
 let network=0,prepared=0,hashed=0
 const make=()=>fixture(async()=>{network++;throw Error('must not dispatch')},false,async f=>{prepared++;return f},async()=>{hashed++;return 'c'.repeat(64)},true)
 const huge=make();await huge.upload({name:'huge.png',size:50*1024*1024+1,lastModified:1},()=>{})
 assert.match(huge.error.value,/原始文件不能超过/)
 assert.equal(prepared,0);assert.equal(huge.storage.length,0)
 const tooLarge=make();await tooLarge.upload({name:'large.png',size:10*1024*1024+1,lastModified:1},()=>{})
 assert.match(tooLarge.error.value,/图片不能超过/)
 assert.equal(prepared,1);assert.equal(tooLarge.storage.length,0)
 assert.equal(hashed,0);assert.equal(network,0)
})

test('switching seller while actual source-file preparation is pending never reserves a request or sends',async()=>{
 let release,network=0,done=0
 const view=fixture(async()=>{network++;throw Error('must not dispatch')},false,async f=>f,()=>new Promise(r=>{release=r}),true)
 const waiting=view.upload({name:'same.png',size:3,lastModified:1},()=>done++)
 await new Promise(setImmediate)
 assert.equal(typeof release,'function')
 view.sellerPage.current=false;release('c'.repeat(64));await waiting
 assert.equal(done,1);assert.equal(network,0);assert.equal(view.storage.length,0)
})


test('video source bytes also bind the actual upload request ID without modifying multipart type',async()=>{
 const a=new File([new Uint8Array([1,2,3])],'same.mp4',{type:'video/mp4',lastModified:77})
 const b=new File([new Uint8Array([1,2,4])],'same.mp4',{type:'video/mp4',lastModified:77})
 const ids=[]
 const view=fixture(async(_url,init)=>{
  assert.equal(init.body.get('type'),'video')
  ids.push(init.body.get('requestId'))
  return {ok:false,status:409,json:async()=>({ok:false,message:'synthetic pending'})}
 },false,async f=>f,realHash,true)
 await view.upload(a,()=>{});await view.upload(b,()=>{});await view.upload(a,()=>{})
 assert.equal(ids.length,3);assert.notEqual(ids[0],ids[1]);assert.equal(ids[0],ids[2])
})
