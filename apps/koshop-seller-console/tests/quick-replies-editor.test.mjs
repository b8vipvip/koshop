import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import * as quickContract from '../server/quick-replies-contract.mjs'

const revisionFor=(id,content)=>'"qr-'+createHash('sha256').update(JSON.stringify([id,content])).digest('hex')+'"'

const libraryRevision='"qr-library-'+'a'.repeat(64)+'"'

function fixture(readResponse = { ok:true, items: [] }, allowImport=true, readHandler, previewHandler) {
  const src = readFileSync(new URL('../src/components/QuickRepliesPage.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const writes = [], confirmations=[], deadlines=new Map(), downloads=[], blobs=[], revoked=[]
  let unmount,seq=0
  const withBody=response=>{
    if('body' in response)return response
    let cancelled=false
    const body=new ReadableStream({
      async pull(controller){
        try{
          const value=await response.json()
          if(!cancelled){controller.enqueue(new TextEncoder().encode(JSON.stringify(value)));controller.close()}
        }catch(e){if(!cancelled)controller.error(e)}
      },
      cancel(){cancelled=true}
    },{highWaterMark:0})
    return {...response,headers:new Headers(),body}
  }
  const fetch = (url, options) => (options?.method && options.method !== "GET"
    ? new Promise(resolve => writes.push({
        url, options, resolveRaw:resolve, resolve: (ok = true, bodyOk = ok, override) => {
          const input=url.endsWith('/import')?JSON.parse(options.body).items:null
          const items=input?.map((q,i)=>({id:typeof q?.id==='string'&&q.id.trim()?q.id.trim():'fixture-generated-'+i,content:(typeof q==='string'?q:q.content).trim()}))
          const payload=options.body?JSON.parse(options.body):{}
          const item=typeof payload.content==='string'?{id:options.method==='PUT'?decodeURIComponent(url.split('/').at(-1)):(payload.requestId??'fixture-created'),content:payload.content.trim()}:undefined
          return resolve({ok,status:ok?200:422,json:async()=>override??({ok:bodyOk,message:'旧请求失败',...(items?{items}:{}),...(item?{item:{...item,revision:revisionFor(item.id,item.content)}}:{}),...(options.method==='DELETE'?{deletedId:decodeURIComponent(url.split('/').at(-1))}:{})})})
        },
      }))
    : url.endsWith('/import-preview') ? (previewHandler?previewHandler(url,options):Promise.resolve({ok:true,status:200,json:async()=>({ok:true,count:1,revision:libraryRevision})}))
    : readHandler ? readHandler(url,options) : Promise.resolve({ ok: true, status:200, json: async () => readResponse })).then(withBody)
  const vue = { ref: value => ({ value }), onMounted() {}, onBeforeUnmount(fn) {unmount=fn} }
  const state = new Function('require', 'exports', 'defineEmits', 'fetch','confirm','window','clearTimeout','document','URL','setTimeout',
    outputText + '\nreturn { editing, editError, begin, save, importReplies, notice, replies, load, keyword, scheduleLoad, exportReplies, remove };')(
    name => name === 'vue' ? vue : name.includes('quick-replies-contract')?quickContract:{}, {}, () => {}, fetch,message=>{confirmations.push(message);return allowImport},{setTimeout:(fn,ms)=>{deadlines.set(++seq,{fn,ms});return seq}},id=>deadlines.delete(id),
    {createElement:()=>({href:"",download:"",click(){downloads.push({href:this.href,download:this.download})}})},
    {createObjectURL:blob=>{blobs.push(blob);return "blob:fixture-"+blobs.length},revokeObjectURL:url=>revoked.push(url)},
    (fn,ms)=>{deadlines.set(++seq,{fn,ms});return seq},
  )
  return { ...state, rawBegin:state.begin,rawRemove:state.remove,
    begin:q=>state.begin(q?.id&&!Object.hasOwn(q,'revision')?{...q,revision:revisionFor(q.id,q.content)}:q),
    remove:(id,revision=revisionFor(id,'fixture'))=>state.remove(id,revision),
    writes,confirmations,deadlines,downloads,blobs,revoked,unmount:()=>unmount?.() }
}

test('an old save does not close the replacement editor or apply a stale error', async () => {
  for (const success of [true, false]) {
    const view = fixture()
    view.begin({ id: 'a', content: 'phrase A' })
    const save = view.save()
    view.editing.value = null
    view.begin({ id: 'b', content: 'unsaved phrase B' })
    view.writes[0].resolve(success)
    await save
    assert.equal(view.editing.value.id,'b')
    assert.equal(view.editing.value.content,'unsaved phrase B')
    assert.equal(view.editError.value, '')
  }
})

test('repeated save sends once and successful current completion closes that editor', async () => {
  const view = fixture()
  view.begin({ id: 'a', content: 'phrase A' })
  const first = view.save()
  const second = view.save()
  assert.equal(view.writes.length, 1)
  assert.equal(view.writes[0].options.method, 'PUT')
  assert.equal(JSON.parse(view.writes[0].options.body).content, 'phrase A')
  view.writes[0].resolve()
  await Promise.all([first, second])
  assert.equal(view.editing.value, null)
})

test('the UI can re-import its own version 1 export and accepts a legacy array', async()=>{
  for(const payload of [{version:1,items:[{id:'stable-id',content:'short reply'}]},['legacy reply']]){
    const view=fixture()
    const input={value:'selected',files:[{text:async()=>JSON.stringify(payload)}]}
    const imported=view.importReplies({target:input})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(view.writes.length,1)
    assert.deepEqual(JSON.parse(view.writes[0].options.body),{items:Array.isArray(payload)?payload:payload.items})
    view.writes[0].resolve()
    await imported
    assert.equal(view.notice.value,'导入成功')
    assert.equal(input.value,'')
  }
})
test('invalid export shape never invokes the destructive replace endpoint',async()=>{
  for(const payload of [{version:2,items:[]},{version:1,items:{}},{items:[]} ,null]){
    const view=fixture(),input={value:'selected',files:[{text:async()=>JSON.stringify(payload)}]}
    const imported=view.importReplies({target:input})
    await new Promise(resolve=>setImmediate(resolve))
    for(const write of view.writes)write.resolve(false)
    await imported
    assert.equal(view.writes.length,0)
    assert.match(view.notice.value,/导入失败/)
    assert.equal(input.value,'')
  }
})
test('HTTP success without explicit operation success preserves the current editor',async()=>{
  const view=fixture()
  view.begin({id:'a/b?c#d',content:'needed draft'})
  const saving=view.save()
  assert.equal(view.writes[0].url,'/api/koshop-seller/quick-replies/a%2Fb%3Fc%23d')
  view.writes[0].resolve(true,false)
  await saving
  assert.equal(view.editing.value.content,'needed draft')
  assert.match(view.editError.value,/未确认/)
})

test('malformed list success cannot replace the previous displayed phrases',async()=>{
 const view=fixture({ok:true,items:{unexpected:'shape'}})
 view.replies.value=[{id:'old',content:'known phrase'}]
 await view.load()
 assert.deepEqual(view.replies.value,[{id:'old',content:'known phrase'}])
 assert.match(view.notice.value,/响应无效/)
})

test('oversized quick reply import fails before file read or replacement confirmation',async()=>{
 const view=fixture()
 let reads=0
 const input={value:'selected',files:[{size:quickContract.QUICK_REPLIES_IMPORT_MAX_BYTES+1,text:async()=>{reads++;return '[]'}}]}
 const pending=view.importReplies({target:input});await new Promise(resolve=>setImmediate(resolve))
 for(const write of view.writes)write.resolve()
 await pending
 assert.equal(reads,0)
 assert.equal(view.writes.length,0)
 assert.deepEqual(view.confirmations,[])
 assert.match(view.notice.value,/过大/)
 assert.equal(input.value,'')
})
test('cancelled import replacement preserves data and cannot dispatch',async()=>{
 const view=fixture(undefined,false)
 const input={value:'selected',files:[{size:20,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input});await new Promise(resolve=>setImmediate(resolve))
 for(const write of view.writes)write.resolve()
 await pending
 assert.equal(view.confirmations.length,1)
 assert.match(view.confirmations[0],/替换/)
 assert.equal(view.writes.length,0)
 assert.equal(input.value,'')
})
test('only one quick reply import is prepared/dispatched at a time',async()=>{
 const view=fixture()
 let resolveText
 const input={value:'selected',files:[{size:20,text:()=>new Promise(resolve=>{resolveText=resolve})}]}
 const first=view.importReplies({target:input})
 const duplicate=view.importReplies({target:{value:'duplicate',files:[{size:20,text:async()=>JSON.stringify(['duplicate'])}]}})
 await Promise.resolve()
 for(const write of view.writes)write.resolve()
 await duplicate
 assert.equal(view.writes.length,0)
 resolveText(JSON.stringify(['fixture']))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.confirmations.length,1)
 assert.equal(view.writes.length,1)
 view.writes[0].resolve()
 await first
 assert.equal(view.notice.value,'导入成功')
})
test('an unconfirmed import result is not presented as successful',async()=>{
 const view=fixture()
 const input={value:'selected',files:[{size:20,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input});await new Promise(resolve=>setImmediate(resolve))
 view.writes[0].resolve(true,true,{ok:true,items:[]})
 await pending
 assert.match(view.notice.value,/未确认/)
})
test('closing quick replies while file is loading cannot confirm or submit a late import',async()=>{
 const view=fixture()
 let resolveText
 const input={value:'selected',files:[{size:20,text:()=>new Promise(resolve=>{resolveText=resolve})}]}
 const pending=view.importReplies({target:input})
 view.unmount()
 resolveText(JSON.stringify(['fixture']));await new Promise(resolve=>setImmediate(resolve))
 for(const write of view.writes)write.resolve()
 await pending
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,0)
})

test('library replacement and other in-flight edits cannot overlap',async()=>{
 const view=fixture()
 view.begin({id:'a',content:'existing edit'})
 const saving=view.save()
 const input={value:'selected',files:[{size:20,text:async()=>JSON.stringify(['fixture'])}]}
 await view.importReplies({target:input})
 assert.equal(view.writes.length,1)
 assert.match(view.notice.value,/尚未完成/)
 view.writes[0].resolve();await saving
 let resolveText
 const second={value:'selected',files:[{size:20,text:()=>new Promise(resolve=>{resolveText=resolve})}]}
 const importing=view.importReplies({target:second})
 view.begin({id:'b',content:'new draft'})
 await view.save()
 assert.equal(view.writes.length,1)
 assert.match(view.editError.value,/导入进行中/)
 resolveText(JSON.stringify(['fixture']));await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.writes.length,2)
 view.writes[1].resolve();await importing
})

test('new phrase acknowledgement preserves edits made while saving and binds the created ID',async()=>{
 const view=fixture();view.begin();view.editing.value.content='version A'
 const p=view.save()
 const request=JSON.parse(view.writes[0].options.body)
 assert.match(request.requestId,/^[a-f0-9-]{36}$/)
 view.editing.value.content='version B'
 view.writes[0].resolve();await p
 assert.equal(view.editing.value.content,'version B')
 assert.equal(view.editing.value.id,request.requestId)
 const update=view.save()
 assert.equal(view.writes[1].options.method,'PUT')
 assert.equal(JSON.parse(view.writes[1].options.body).content,'version B')
 view.writes[1].resolve();await update
 assert.equal(view.editing.value,null)
})
test('unconfirmed create retains original request identity and does not duplicate a newly edited phrase',async()=>{
 const view=fixture();view.begin();view.editing.value.content='original'
 const first=view.save()
 const sent=JSON.parse(view.writes[0].options.body)
 assert.match(sent.requestId,/^[a-f0-9-]{36}$/)
 view.writes[0].resolve(true,false);await first
 assert.match(view.editError.value,/未确认/)
 view.editing.value.content='new draft'
 const retry=view.save()
 assert.deepEqual(JSON.parse(view.writes[1].options.body),sent,'Retry reconciles exact original create before any new draft update')
 view.writes[1].resolve();await retry
 assert.equal(view.editing.value.id,sent.requestId)
 assert.equal(view.editing.value.content,'new draft')
})
test('save deadline releases editor slot, retains unknown create ID and refuses wrong acknowledgement',async()=>{
 const view=fixture();view.begin();view.editing.value.content='fixture'
 const first=view.save();const sent=JSON.parse(view.writes[0].options.body)
 const deadline=[...view.deadlines.values()].find(x=>x.ms>=10000)
 assert.ok(deadline,'Save must have a bounded response deadline')
 deadline.fn();await first
 assert.equal(view.writes[0].options.signal.aborted,true)
 assert.equal(view.editing.value.content,'fixture')
 assert.match(view.editError.value,/未确认/)
 const retry=view.save()
 assert.deepEqual(JSON.parse(view.writes[1].options.body),sent)
 view.writes[1].resolve(true,true,{ok:true,item:{id:'wrong',content:'fixture'}});await retry
 assert.equal(view.editing.value.content,'fixture')
 assert.match(view.editError.value,/未确认/)
})


test('superseded search immediately cancels its old fetch and ignores a late result',async()=>{
 const reads=[]
 const view=fixture(undefined,true,(url,options)=>new Promise(resolve=>reads.push({url,options,resolve})))
 const old=view.load()
 view.keyword.value='new'
 view.scheduleLoad()
 assert.equal(reads[0].options?.signal?.aborted,true)
 const debounce=[...view.deadlines.values()].find(x=>x.ms===180)
 debounce.fn()
 reads[1].resolve({ok:true,status:200,json:async()=>({ok:true,items:[{id:'new',content:'new reply'}]})})
 await new Promise(resolve=>setImmediate(resolve))
 reads[0].resolve({ok:true,status:200,json:async()=>({ok:true,items:[{id:'old',content:'old reply'}]})})
 await old
 assert.deepEqual(view.replies.value,[{id:'new',content:'new reply'}])
})

test('a stalled list body has an absolute deadline and does not erase a good snapshot',async()=>{
 const view=fixture(undefined,true,()=>Promise.resolve({ok:true,status:200,json:()=>new Promise(()=>{})}))
 view.replies.value=[{id:'known',content:'known reply'}]
 const pending=view.load()
 await Promise.resolve()
 const deadline=[...view.deadlines.values()].find(x=>x.ms===15000)
 assert.ok(deadline,'list deadline missing')
 deadline.fn()
 assert.equal(await pending,false)
 assert.deepEqual(view.replies.value,[{id:'known',content:'known reply'}])
 assert.match(view.notice.value,/超时/)
})

test('definitive list denial clears stale phrases before parsing a stalled response body',async()=>{
 for (const status of [401,403]) {
  let parsed=0
  const view=fixture(undefined,true,()=>Promise.resolve({ok:false,status,json:()=>{parsed++;return new Promise(()=>{})}}))
  view.replies.value=[{id:'private',content:'old phrase'}]
  const result=view.load()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(view.replies.value,[])
  assert.equal(parsed,0)
  assert.equal(await result,false)
 }
})

test('closing quick replies aborts its pending list and ignores late data',async()=>{
 let resolveRead,signal
 const view=fixture(undefined,true,(url,options)=>new Promise(resolve=>{resolveRead=resolve;signal=options?.signal}))
 const pending=view.load()
 view.unmount()
 assert.equal(signal?.aborted,true)
 resolveRead({ok:true,status:200,json:async()=>({ok:true,items:[{id:'late',content:'late'}]})})
 assert.equal(await pending,false)
 assert.deepEqual(view.replies.value,[])
})

test('duplicate phrase IDs and temporary list failures preserve the last good snapshot',async()=>{
 for (const payload of [
   {status:200,body:{ok:true,items:[{id:'duplicate',content:'a'},{id:'duplicate',content:'b'}]}},
   {status:503,body:{ok:false,message:'暂时不可用'}},
 ]) {
  const view=fixture(undefined,true,()=>Promise.resolve({ok:payload.status===200,status:payload.status,json:async()=>payload.body}))
  view.replies.value=[{id:'known',content:'known reply'}]
  assert.equal(await view.load(),false)
  assert.deepEqual(view.replies.value,[{id:'known',content:'known reply'}])
  assert.ok(view.notice.value)
 }
})


test('export is single-flight and verifies a versioned library before one download',async()=>{
 let resolveExport,reads=0
 const view=fixture(undefined,true,()=>new Promise(resolve=>{reads++;resolveExport=resolve}))
 const first=view.exportReplies(),second=view.exportReplies()
 assert.equal(reads,1)
 resolveExport(new Response(JSON.stringify({version:1,items:[{id:'stable',content:'hello'}]})))
 await Promise.all([first,second])
 assert.equal(view.downloads.length,1)
 assert.equal(view.downloads[0].download,'koshop-quick-replies.json')
 assert.equal(JSON.parse(await view.blobs[0].text()).items[0].content,'hello')
 const release=[...view.deadlines.values()].find(x=>x.ms===1000)
 release.fn()
 assert.deepEqual(view.revoked,[view.downloads[0].href])
})

test('export rejects oversized streams and malformed or duplicate library snapshots',async()=>{
 for(const response of [
  new Response('not json'),
  new Response(JSON.stringify({version:2,items:[]})),
  new Response(JSON.stringify({version:1,items:[{id:'same',content:'a'},{id:'same',content:'b'}]})),
  new Response(new Uint8Array(quickContract.QUICK_REPLIES_IMPORT_MAX_BYTES+1))
 ]){
  const view=fixture(undefined,true,()=>Promise.resolve(response))
  await view.exportReplies()
  assert.equal(view.downloads.length,0)
  assert.ok(view.notice.value)
 }
})

test('export has an absolute deadline and cancellation cannot trigger a delayed download',async()=>{
 for(const close of [false,true]){
  let signal,late
  const stream=new ReadableStream({start(controller){late=controller}})
  const view=fixture(undefined,true,(url,options)=>{signal=options?.signal;return Promise.resolve(new Response(stream))})
  const pending=view.exportReplies()
  await Promise.resolve()
  if(close)view.unmount()
  else{
   const deadline=[...view.deadlines.values()].find(x=>x.ms===15000)
   assert.ok(deadline);deadline.fn()
  }
  assert.equal(signal?.aborted,true)
  await pending
  try{late.enqueue(new TextEncoder().encode('{"version":1,"items":[]}'));late.close()}catch{}
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(view.downloads.length,0)
  if(!close)assert.match(view.notice.value,/超时/)
 }
})

test('export definitive authorization rejection discards the body and old list',async()=>{
 let cancelled=false
 const stream=new ReadableStream({cancel(){cancelled=true}})
 const view=fixture(undefined,true,()=>Promise.resolve(new Response(stream,{status:401})))
 view.replies.value=[{id:'private',content:'old phrase'}]
 await view.exportReplies()
 assert.equal(cancelled,true)
 assert.deepEqual(view.replies.value,[])
 assert.equal(view.downloads.length,0)
})

test('large valid exports and chunked UTF-8 survive the streaming byte limit',async()=>{
 const entries=Array.from({length:500},(_,i)=>({id:String(i).padStart(128,'a'),content:'\u0000'.repeat(1999)+'猫'}))
 const raw=JSON.stringify({version:1,items:entries})
 assert.ok(new TextEncoder().encode(raw).length>1024*1024)
 const bytes=new TextEncoder().encode(raw)
 const stream=new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=65537)c.enqueue(bytes.slice(i,i+65537));c.close()}})
 const view=fixture(undefined,true,()=>Promise.resolve(new Response(stream)))
 await view.exportReplies()
 assert.equal(view.downloads.length,1)
 assert.equal(await view.blobs[0].text(),raw)
})

test('confirmed list denial cancels a pending export before any late download',async()=>{
 let resolveExport,signal
 const view=fixture(undefined,true,(url,options)=>url.endsWith('/export')?
  new Promise(resolve=>{resolveExport=resolve;signal=options.signal}):
  Promise.resolve(new Response('',{status:403})))
 const pending=view.exportReplies()
 await view.load()
 assert.equal(signal.aborted,true)
 await pending
 resolveExport(new Response(JSON.stringify({version:1,items:[]})))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.downloads.length,0)
 assert.match(view.notice.value,/权限/)
})


test('delete is single-flight per phrase and verifies the exact confirmation',async()=>{
 const view=fixture({ok:true,items:[]})
 view.replies.value=[{id:'a/b',content:'first'}]
 const first=view.remove('a/b'),second=view.remove('a/b')
 assert.equal(view.writes.length,1)
 assert.equal(view.confirmations.length,1)
 assert.equal(view.writes[0].url,'/api/koshop-seller/quick-replies/a%2Fb')
 view.writes[0].resolve(true,true,{ok:true,deletedId:'wrong'})
 await Promise.all([first,second])
 assert.deepEqual(view.replies.value,[{id:'a/b',content:'first'}])
 assert.match(view.notice.value,/未确认/)
})

test('delete deadline releases the single-flight without automatic replay or false success',async()=>{
 const view=fixture()
 view.replies.value=[{id:'a',content:'first'}]
 const p=view.remove('a')
 const deadline=[...view.deadlines.values()].find(x=>x.ms===15000)
 assert.ok(deadline,'delete deadline missing');deadline.fn()
 await p
 assert.equal(view.writes[0].options.signal.aborted,true)
 assert.equal(view.writes.length,1)
 assert.deepEqual(view.replies.value,[{id:'a',content:'first'}])
 assert.match(view.notice.value,/未确认/)
 view.writes[0].resolve()
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(view.replies.value,[{id:'a',content:'first'}])
})

test('confirmed delete refreshes only the live view and does not report stale errors after close',async()=>{
 let reads=0
 const view=fixture(undefined,true,()=>{reads++;return Promise.resolve({ok:true,status:200,json:async()=>({ok:true,items:[]})})})
 view.replies.value=[{id:'a',content:'first'}]
 const p=view.remove('a')
 view.writes[0].resolve()
 await p
 assert.equal(reads,1)
 assert.deepEqual(view.replies.value,[])
 const old=view.remove('b')
 view.unmount()
 view.writes[1].resolve(false)
 await old
 assert.equal(reads,1)
 assert.equal(view.notice.value,'')
})


test('delete denial clears stale phrases without waiting for a body',async()=>{
 let cancelled=false
 const view=fixture()
 view.replies.value=[{id:'a',content:'private reply'}]
 const pending=view.remove('a')
 view.writes[0].resolveRaw(new Response(new ReadableStream({cancel(){cancelled=true}}),{status:403}))
 await pending
 assert.equal(cancelled,true)
 assert.deepEqual(view.replies.value,[])
 assert.match(view.notice.value,/权限/)
})

test('a stalled local import read expires without confirmation or mutation',async()=>{
 const view=fixture()
 let resolveText
 const input={value:'selected',files:[{size:10,text:()=>new Promise(resolve=>{resolveText=resolve})}]}
 const pending=view.importReplies({target:input})
 const deadline=[...view.deadlines.values()].find(x=>x.ms===15000)
 assert.ok(deadline,'local read deadline missing');deadline.fn()
 await pending
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,0)
 assert.equal(input.value,'')
 assert.match(view.notice.value,/超时/)
 resolveText('["late"]')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.writes.length,0)
})

test('a stalled import replacement is unconfirmed at the deadline and never replayed',async()=>{
 const view=fixture()
 const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.writes.length,1)
 const deadline=[...view.deadlines.values()].find(x=>x.ms===60000)
 assert.ok(deadline,'upload and response deadline missing');deadline.fn()
 await pending
 assert.equal(view.writes[0].options.signal.aborted,true)
 assert.equal(view.writes.length,1)
 assert.equal(input.value,'')
 assert.match(view.notice.value,/未确认/)
 view.writes[0].resolve()
 await new Promise(resolve=>setImmediate(resolve))
 assert.match(view.notice.value,/未确认/)
})

test('closing a stalled local file read releases the import preparation even without file completion',async()=>{
 const view=fixture()
 const input={value:'selected',files:[{size:10,text:()=>new Promise(()=>{})}]}
 const pending=view.importReplies({target:input})
 view.unmount()
 const result=await Promise.race([pending.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))])
 assert.equal(result,true)
 assert.equal(input.value,'')
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,0)
})

test('definitive list denial ends import preparation without later replacement',async()=>{
 const view=fixture(undefined,true,()=>Promise.resolve(new Response('',{status:401})))
 let resolveFile
 const input={value:'selected',files:[{size:10,text:()=>new Promise(resolve=>{resolveFile=resolve})}]}
 const pending=view.importReplies({target:input})
 await view.load()
 await pending
 resolveFile('["fixture"]')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,0)
 assert.match(view.notice.value,/登录已过期/)
})

test('import definitive rejection discards old list and stalled error body',async()=>{
 const view=fixture()
 let cancelled=false
 view.replies.value=[{id:'private',content:'old reply'}]
 const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 view.writes[0].resolveRaw(new Response(new ReadableStream({cancel(){cancelled=true}}),{status:401}))
 await pending
 assert.equal(cancelled,true)
 assert.deepEqual(view.replies.value,[])
 assert.match(view.notice.value,/登录已过期/)
 assert.equal(input.value,'')
})

test('confirmed import with a failed reload is distinguished from an unknown import result',async()=>{
 const view=fixture(undefined,true,()=>Promise.resolve({ok:false,status:503,json:async()=>({ok:false,message:'暂时不可用'})}))
 const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 view.writes[0].resolve()
 await pending
 assert.match(view.notice.value,/导入已确认/)
 assert.match(view.notice.value,/暂时不可用/)
 assert.equal(view.writes.length,1)
})

test('reopened editor cannot send a second update while the same phrase save is unresolved',async()=>{
 const view=fixture()
 view.begin({id:'same',content:'first'})
 const first=view.save()
 view.editing.value=null
 view.begin({id:'same',content:'second'})
 await Promise.race([view.save(),new Promise(resolve=>setImmediate(resolve))])
 assert.equal(view.writes.length,1)
 assert.equal(view.editing.value.content,'second')
 assert.match(view.editError.value,/进行中/)
 view.writes[0].resolve()
 await first
 assert.equal(view.editing.value.content,'second')
 const second=view.save()
 assert.equal(view.writes.length,2)
 assert.equal(JSON.parse(view.writes[1].options.body).content,'second')
 view.writes[1].resolve()
 await second
 assert.equal(view.editing.value,null)
})

test('a save and delete of the same phrase cannot overlap, while other IDs remain independent',async()=>{
 const view=fixture()
 view.begin({id:'a',content:'draft'})
 const first=view.save()
 await Promise.race([view.remove('a'),new Promise(resolve=>setImmediate(resolve))])
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,1)
 const other=view.remove('b')
 assert.equal(view.writes.length,2)
 view.writes[1].resolve()
 await other
 view.writes[0].resolve()
 await first
 const deleting=view.remove('a')
 view.begin({id:'a',content:'new draft'})
 await Promise.race([view.save(),new Promise(resolve=>setImmediate(resolve))])
 assert.equal(view.writes.length,3)
 assert.equal(view.editing.value.content,'new draft')
 assert.match(view.editError.value,/进行中/)
 view.writes[2].resolve()
 await deleting
 assert.equal(view.editing.value.content,'new draft')
})


test('existing update and delete send the exact observed phrase revision and reject old-server rows without one',async()=>{
 const view=fixture()
 const revision=revisionFor('a/b','old')
 view.rawBegin({id:'a/b',content:'old',revision})
 view.editing.value.content='new draft'
 const pending=view.save()
 assert.equal(view.writes[0].options.headers['if-match'],revision)
 view.writes[0].resolve();await pending
 const del=view.rawRemove('a/b',revision)
 assert.equal(view.writes[1].options.headers['if-match'],revision)
 view.writes[1].resolve();await del
 view.rawBegin({id:'legacy',content:'old server row'})
 await Promise.race([view.save(),new Promise(resolve=>setImmediate(resolve))])
 assert.equal(view.writes.length,2)
 assert.match(view.editError.value,/版本/)
 await Promise.race([view.rawRemove('legacy'),new Promise(resolve=>setImmediate(resolve))])
 assert.equal(view.writes.length,2)
 assert.match(view.notice.value,/版本/)
})

test('a conditional save conflict keeps the original draft and revision rather than silently rebasing',async()=>{
 const revision=revisionFor('a','old')
 const view=fixture({ok:true,items:[{id:'a',content:'newer server text',revision:revisionFor('a','newer server text')}]})
 view.rawBegin({id:'a',content:'old',revision})
 view.editing.value.content='my unsaved draft'
 const pending=view.save()
 view.writes[0].resolveRaw(new Response(null,{status:412}))
 await pending
 assert.equal(view.editing.value.content,'my unsaved draft')
 assert.equal(view.editing.value.revision,revision)
 assert.match(view.editError.value,/变更/)
 assert.equal(view.writes.length,1)
})

test('new create acknowledgement supplies the exact revision for further edits in the same editor',async()=>{
 const view=fixture();view.begin();view.editing.value.content='created'
 const first=view.save(),id=JSON.parse(view.writes[0].options.body).requestId
 view.editing.value.content='unsaved edit'
 view.writes[0].resolve();await first
 assert.equal(view.editing.value.revision,revisionFor(id,'created'))
 const second=view.save()
 assert.equal(view.writes[1].options.headers['if-match'],revisionFor(id,'created'))
 view.writes[1].resolve();await second
 assert.equal(view.editing.value,null)
})

test('delete conflict refreshes the actual newer row and never retries automatically',async()=>{
 const current={id:'a',content:'new content',revision:revisionFor('a','new content')}
 const view=fixture({ok:true,items:[current]})
 const pending=view.rawRemove('a',revisionFor('a','old content'))
 view.writes[0].resolveRaw(new Response(null,{status:412}))
 await pending
 assert.equal(view.writes.length,1)
 assert.deepEqual(view.replies.value,[current])
 assert.match(view.notice.value,/变更/)
})

test('definitive save rejection clears stale list immediately and keeps the unsaved editor draft',async()=>{
 let cancelled=false
 const view=fixture()
 view.replies.value=[{id:'a',content:'old'}]
 view.begin({id:'a',content:'old'})
 view.editing.value.content='unsaved draft'
 const pending=view.save()
 view.writes[0].resolveRaw(new Response(new ReadableStream({cancel(){cancelled=true}}),{status:403}))
 await pending
 assert.equal(cancelled,true)
 assert.deepEqual(view.replies.value,[])
 assert.equal(view.editing.value.content,'unsaved draft')
 assert.match(view.editError.value,/权限/)
})


test('import snapshots the current library before confirmation and sends its exact conditional revision',async()=>{
 let resolvePreview
 const view=fixture(undefined,true,undefined,()=>new Promise(resolve=>{resolvePreview=resolve}))
 const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(typeof resolvePreview,'function')
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,0)
 resolvePreview({ok:true,status:200,json:async()=>({ok:true,count:42,revision:libraryRevision})})
 await new Promise(resolve=>setImmediate(resolve))
 assert.match(view.confirmations[0],/42/)
 assert.equal(view.writes[0].options.headers['if-match'],libraryRevision)
 view.writes[0].resolve();await pending
 assert.equal(view.notice.value,'导入成功')
})

test('invalid or missing library preview cannot confirm or replace the current library',async()=>{
 for(const data of [{ok:true,count:0},{ok:true,count:501,revision:libraryRevision},{ok:true,count:3,revision:'bad'}]){
  const view=fixture(undefined,true,undefined,()=>Promise.resolve({ok:true,status:200,json:async()=>data}))
  const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
  const pending=view.importReplies({target:input})
  await new Promise(resolve=>setImmediate(resolve))
  for(const write of view.writes)write.resolve()
  await pending
  assert.equal(view.confirmations.length,0)
  assert.equal(view.writes.length,0)
  assert.match(view.notice.value,/版本/)
 }
})

test('import precondition conflict cannot silently replace or replay the newer library',async()=>{
 const current={id:'newer',content:'newer',revision:revisionFor('newer','newer')}
 const view=fixture({ok:true,items:[current]})
 const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 view.writes[0].resolveRaw(new Response(null,{status:412}))
 await pending
 assert.equal(view.writes.length,1)
 assert.deepEqual(view.replies.value,[current])
 assert.match(view.notice.value,/未执行导入/)
 assert.equal(input.value,'')
})

test('stalled import preview times out or cancels on close before confirmation',async()=>{
 for(const close of [false,true]){
  let signal,resolvePreview
  const view=fixture(undefined,true,undefined,(_url,options)=>new Promise(resolve=>{signal=options.signal;resolvePreview=resolve}))
  const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
  const pending=view.importReplies({target:input})
  await new Promise(resolve=>setImmediate(resolve))
  if(close)view.unmount()
  else{
   const deadline=[...view.deadlines.values()].find(x=>x.ms===15000)
   assert.ok(deadline);deadline.fn()
  }
  await pending
  assert.equal(signal.aborted,true)
  resolvePreview({ok:true,status:200,json:async()=>({ok:true,count:1,revision:libraryRevision})})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(view.confirmations.length,0)
  assert.equal(view.writes.length,0)
  if(!close)assert.match(view.notice.value,/短语库超时/)
 }
})

test('oversized chunked list JSON cannot replace previous verified phrases',async()=>{
 const limit=quickContract.QUICK_REPLIES_IMPORT_MAX_BYTES
 let cancelled=false,sent=0
 const encoder=new TextEncoder()
 const stream=new ReadableStream({pull(c){
  if(sent===0)c.enqueue(encoder.encode('{"ok":true,"items":[{"id":"new","content":"new"}],"padding":"'))
  else if(sent<=8)c.enqueue(encoder.encode('x'.repeat(Math.ceil(limit/7))))
  else{c.enqueue(encoder.encode('"}'));c.close()}
  sent++
 },cancel(){cancelled=true}})
 const view=fixture(undefined,true,()=>Promise.resolve(new Response(stream)))
 view.replies.value=[{id:'verified',content:'old'}]
 const result=await view.load()
 assert.equal(result,false)
 assert.equal(cancelled,true)
 assert.deepEqual(view.replies.value,[{id:'verified',content:'old'}])
 assert.match(view.notice.value,/过大/)
})

test('declared oversized list is cancelled before reading a hostile stalled body',async()=>{
 let cancelled=false
 const view=fixture(undefined,true,()=>Promise.resolve(new Response(new ReadableStream({cancel(){cancelled=true}}),{
  headers:{'content-length':String(quickContract.QUICK_REPLIES_IMPORT_MAX_BYTES+1)}
 })))
 const pending=view.load()
 const result=await Promise.race([pending,new Promise(resolve=>setImmediate(()=>resolve('pending')))])
 assert.equal(result,false)
 assert.equal(cancelled,true)
})

test('oversized import-preview response cannot trigger confirmation or replacement',async()=>{
 const view=fixture(undefined,true,undefined,()=>Promise.resolve(new Response(JSON.stringify({
  ok:true,count:1,revision:libraryRevision,padding:'x'.repeat(65537)
 }))))
 const input={value:'selected',files:[{size:10,text:async()=>JSON.stringify(['fixture'])}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 for(const write of view.writes)write.resolve()
 await pending
 assert.equal(view.confirmations.length,0)
 assert.equal(view.writes.length,0)
 assert.match(view.notice.value,/过大/)
})

test('large valid list and confirmed import response fit the dedicated library byte budget',async()=>{
 const entries=Array.from({length:500},(_,i)=>({id:String(i).padStart(128,'a'),content:'\u0000'.repeat(1999)+'猫'}))
 const items=entries.map(q=>({...q,revision:revisionFor(q.id,q.content)}))
 const raw=JSON.stringify({ok:true,items})
 assert.ok(new TextEncoder().encode(raw).length>1024*1024)
 const view=fixture(undefined,true,()=>Promise.resolve(new Response(raw)))
 assert.equal(await view.load(),true)
 assert.deepEqual(view.replies.value,items)
 const file=JSON.stringify({version:1,items:entries})
 const input={value:'selected',files:[{size:new TextEncoder().encode(file).length,text:async()=>file}]}
 const pending=view.importReplies({target:input})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(view.writes.length,1)
 view.writes[0].resolveRaw(new Response(raw))
 await pending
 assert.equal(view.notice.value,'导入成功')
})

test('oversized mutation acknowledgement does not close an unconfirmed editor or resend',async()=>{
 const view=fixture()
 view.begin();view.editing.value.content='new phrase'
 const pending=view.save()
 const id=JSON.parse(view.writes[0].options.body).requestId
 view.writes[0].resolveRaw(new Response(JSON.stringify({ok:true,item:{id,content:'new phrase',revision:revisionFor(id,'new phrase')},padding:'x'.repeat(65537)}),{status:201}))
 await pending
 assert.equal(view.writes.length,1)
 assert.equal(view.editing.value.content,'new phrase')
 assert.equal(view.editing.value.pendingCreate.id,id)
 assert.match(view.editError.value,/未确认/)
})
