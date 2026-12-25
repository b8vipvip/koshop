import assert from 'node:assert/strict'
import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createQuickRepliesStore } from '../server/quick-replies-store.mjs'

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), 'koshop-quick-replies-'))
  return { root, file: join(root, 'private', 'quick-replies.json'), store: createQuickRepliesStore(join(root, 'private', 'quick-replies.json')) }
}

test('initializes defaults and supports search, create, update, and delete', async () => {
  const f = await fixture()
  try {
    const initial = await f.store.list()
    assert.equal(initial.length, 1)
    const created = await f.store.create('退款政策说明')
    assert.equal((await f.store.list('退款')).length, 1)
    assert.equal((await f.store.list('物流')).length, 0)

    const updated = await f.store.update(created.id, '新的退款说明')
    assert.equal(updated.content, '新的退款说明')
    assert.equal((await f.store.list('新的')).length, 1)

    await f.store.remove(created.id)
    assert.equal((await f.store.list('新的')).length, 0)
    assert.equal((await f.store.list()).length, 1)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('imports atomically, rejects invalid data, and supports export round-trip', async () => {
  const f = await fixture()
  try {
    const before = await f.store.list()
    assert.throws(() => f.store.replace([{ content: 'valid' }, { content: '   ' }]), /不能为空/)
    assert.deepEqual(await f.store.list(), before)

    const imported = await f.store.replace(['第一条', { id: 'stable-id', content: '第二条' }])
    assert.equal(imported.length, 2)
    assert.deepEqual(await f.store.list(), imported)
    assert.throws(() => f.store.replace(Array.from({ length: 501 }, (_, i) => `条目 ${i}`)), /最多允许/)
    assert.deepEqual(await f.store.list(), imported)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('serializes concurrent creates and does not hide corrupted storage', async () => {
  const f = await fixture()
  try {
    await f.store.list()
    await Promise.all(Array.from({ length: 20 }, (_, i) => f.store.create(`并发短语 ${i}`)))
    assert.equal((await f.store.list()).length, 21)

    await fs.writeFile(f.file, '{invalid-json')
    await assert.rejects(f.store.list(), SyntaxError)
    assert.equal(await fs.readFile(f.file, 'utf8'), '{invalid-json')
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('rejects unaddressable dot-segment import IDs without replacing existing phrases',async()=>{
 const f=await fixture()
 try{
  const before=await f.store.list()
  for(const id of ['.','..',' .. ']){
   await assert.rejects(async()=>f.store.replace([{id,content:'fixture'}]),/ID 无效/)
   assert.deepEqual(await f.store.list(),before)
  }
  const result=await f.store.replace([{id:'a/b?c#d',content:'route encoded by UI'}])
  assert.deepEqual(await f.store.update(result[0].id,'updated'),{id:'a/b?c#d',content:'updated'})
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}}
test('revoked quick reply writes cannot reach atomic replacement, including a queued mutation', {timeout:5000}, async()=>{
 const root=await fs.mkdtemp(join(tmpdir(),'koshop-quick-owner-')),file=join(root,'private','quick-replies.json')
 let pause=null
 const io={...fs,open:async(...args)=>{
  const handle=await fs.open(...args)
  if(args[1]!=='wx'||!pause)return handle
  const gate=pause;pause=null
  return {writeFile:handle.writeFile.bind(handle),chmod:handle.chmod.bind(handle),
    sync:async()=>{await handle.sync();gate.started.resolve();await gate.release.promise},close:handle.close.bind(handle)}
 }}
 const store=createQuickRepliesStore(file,{io})
 let allowed=true
 const authorize=()=>{if(!allowed)throw Object.assign(Error('fixture revoked'),{status:401})}
 function pauseNext(){const gate={started:deferred(),release:deferred()};pause=gate;return gate}
 let gate
 try{
  await store.list()
  gate=pauseNext()
  const first=store.create('first remains committed')
  await gate.started.promise
  const queued=store.create('stale queued',authorize)
  const rejected=assert.rejects(queued,error=>error.status===401)
  allowed=false;gate.release.resolve()
  const item=await first;await rejected
  assert.equal((await store.list()).some(x=>x.content==='stale queued'),false)
  const original=await fs.readFile(file,'utf8')
  allowed=true;gate=pauseNext()
  const midWrite=store.update(item.id,'stale before rename',authorize)
  const midRejected=assert.rejects(midWrite,error=>error.status===401)
  await gate.started.promise
  allowed=false;gate.release.resolve();await midRejected
  assert.equal(await fs.readFile(file,'utf8'),original,'Revocation before rename leaves durable data unchanged')
  assert.equal((await fs.readdir(join(root,'private'))).some(name=>name.endsWith('.tmp')),false,'Rejected commit removes temporary file')
  await assert.rejects(store.remove(item.id,authorize),error=>error.status===401)
  await assert.rejects(store.replace(['stale import'],authorize),error=>error.status===401)
  assert.equal(await fs.readFile(file,'utf8'),original)
  allowed=true
  assert.equal((await store.update(item.id,'authorized retry',authorize)).content,'authorized retry')
 }finally{gate?.release.resolve();await fs.rm(root,{recursive:true,force:true})}
})

test('all actual BFF quick reply mutation routes pass a live authorization check to storage',async()=>{
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
 assert.ok(start>=0&&end>start)
 let allowed=true
 const calls=[]
 const mutation=name=>async(...args)=>{calls.push(name);assert.equal(typeof args.at(-1),'function');allowed=false;const authorize=name==='update'?args[2]:args[1];assert.equal(typeof authorize,'function');authorize();throw Error('revoked write reached commit')}
 const store={create:mutation('create'),replace:mutation('replace'),update:mutation('update'),remove:mutation('remove')}
 const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
  source.slice(start,end)+';return quickRepliesApi')(store,()=>allowed,()=>({status:401}),async()=>({content:'fixture',items:['fixture']}),(_r,status)=>({status}),(_r,e)=>({status:e.status}),7*1024*1024,async()=>{})
 const root='http://fixture/api/koshop-seller/quick-replies'
 for(const [method,suffix] of [['POST',''],['POST','/import'],['PUT','/fixture'],['DELETE','/fixture']]){
  allowed=true
  const response=await impl({method},{},new URL(root+suffix))
  assert.equal(response.status,401)
 }
 assert.deepEqual(calls,['create','replace','update','remove'])
})

test('imports reject IDs that cannot round-trip through browser URL encoding without replacing saved data',async()=>{
 const f=await fixture()
 try{
  const before=await f.store.list()
  for(const id of ['\ud800','\udfff','fixture\ud800x']){
   assert.throws(()=>encodeURIComponent(id),URIError)
   await assert.rejects(async()=>f.store.replace([{id,content:'fixture'}]),/ID 无效/)
   assert.deepEqual(await f.store.list(),before)
  }
  const values=await f.store.replace([{id:'有效😀/x',content:'valid'}])
  const id=decodeURIComponent(encodeURIComponent(values[0].id))
  assert.equal((await f.store.update(id,'edited')).content,'edited')
  // Old readable stores may contain such IDs. Never silently reset or
  // manufacture a replacement identity; explicit import can fix the ID.
  await fs.writeFile(f.file,JSON.stringify({items:[{id:'\ud800',content:'legacy readable'}]}))
  assert.deepEqual(await f.store.list(),[{id:'\ud800',content:'legacy readable'}])
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})
test('actual quick reply route rejects malformed percent/oversized IDs before mutation',async()=>{
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
 let writes=0
 const store={update:async()=>{writes++},remove:async()=>{writes++}}
 const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
  source.slice(start,end)+';return quickRepliesApi')(store,()=>true,()=>({status:401}),async()=>({content:'fixture'}),(_r,status)=>({status}),(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{})
 const root='http://fixture/api/koshop-seller/quick-replies/'
 for(const suffix of ['%ZZ','%ED%A0%80','a'.repeat(129)]){
  for(const method of ['PUT','DELETE']){
   const response=await impl({method},{},new URL(root+suffix))
   assert.equal(response.status,400)
  }
 }
 assert.equal(writes,0)
})

test('actual quick reply export at supported limits can be imported without raising general JSON cap',async()=>{
 const {Readable}=await import('node:stream')
 const {readJsonLimited}=await import('../server/request-body.mjs')
 const f=await fixture()
 try{
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
  const generalLimit=1024*1024, importLimit=7*1024*1024
  const limits=[]
  const body=async(req,limit=generalLimit)=>{limits.push(limit);return readJsonLimited(req,limit,Number(req.headers?.['content-length']||0))}
  const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
    source.slice(start,end)+';return quickRepliesApi')(f.store,()=>true,()=>({status:401}),body,(_r,status,data)=>({status,data}),(_r,e)=>({status:e.status||502}),importLimit,async()=>{})
  const root='http://fixture/api/koshop-seller/quick-replies'
  const original=Array.from({length:500},(_,i)=>({id:'id-'+i+'-'+String.fromCharCode(1).repeat(120),content:String.fromCharCode(0).repeat(2000)}))
  await f.store.replace(original)
  const exported=await impl({method:'GET'},{},new URL(root+'/export'))
  assert.equal(exported.status,200);assert.deepEqual(exported.data,{version:1,items:original})
  const bytes=Buffer.from(JSON.stringify(exported.data))
  assert.ok(bytes.length>generalLimit&&bytes.length<=importLimit)
  const request=(value,length=value.length)=>Object.assign(Readable.from([value]),{method:'POST',headers:{'content-length':String(length)}})
  const restored=await impl(request(bytes),{},new URL(root+'/import'))
  assert.equal(restored.status,200,'The exported maximum valid library must round-trip through the actual import route')
  assert.deepEqual(await f.store.list(),original)
  assert.equal(limits.at(-1),importLimit)
  const general=await impl(request(bytes),{},new URL(root))
  assert.equal(general.status,413,'Ordinary create request retains general JSON cap')
  assert.equal(limits.at(-1),generalLimit)
  const tooLarge=await impl(request(bytes,importLimit+1),{},new URL(root+'/import'))
  assert.equal(tooLarge.status,413)
  const chunked=Object.assign(Readable.from([Buffer.alloc(importLimit),Buffer.from('x')]),{method:'POST',headers:{}})
  const oversizedChunked=await impl(chunked,{},new URL(root+'/import'))
  assert.equal(oversizedChunked.status,413,'Chunked imports cannot bypass the bound')
  const wrongVersion=Buffer.from(JSON.stringify({version:2,items:['must not replace']}))
  assert.equal((await impl(request(wrongVersion),{},new URL(root+'/import'))).status,422)
  assert.deepEqual(await f.store.list(),original,'An oversized or unsupported-version import cannot replace the saved library')
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('quick reply creation with the same request ID reconciles lost acknowledgement without duplicate entry',async()=>{
 const f=await fixture()
 try{
  const id='a1a2a3a4-1111-4111-8111-123456789abc'
  const before=(await f.store.list()).length
  const first=await f.store.create('same content',undefined,id)
  const replay=await f.store.create('same content',undefined,id)
  assert.deepEqual(first,{id,content:'same content'})
  assert.deepEqual(replay,first)
  assert.equal((await f.store.list()).length,before+1)
  await assert.rejects(async()=>f.store.create('different content',undefined,id),e=>e.status===409)
  await assert.rejects(async()=>f.store.create('bad token',undefined,'not-a-uuid'),e=>e.status===422)
  assert.equal((await f.store.list()).length,before+1)
  const legacy=await f.store.create('legacy same content')
  assert.notEqual(legacy.id,id,'Legacy explicit distinct create still works')
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('actual BFF create route returns the same explicit phrase ID on retry',async()=>{
 const f=await fixture()
 try{
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
  const requestId='b1b2b3b4-2222-4222-8222-123456789abc'
  let payload={requestId,content:'first'}
  const root=new URL('http://fixture/api/koshop-seller/quick-replies')
  const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
    source.slice(start,end)+';return quickRepliesApi')(f.store,()=>true,()=>({status:401}),async()=>payload,(_r,status,data)=>({status,data}),(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{})
  const first=await impl({method:'POST'},{},root),retry=await impl({method:'POST'},{},root)
  assert.equal(first.status,201);assert.deepEqual(first.data.item,{id:requestId,content:'first',revision:f.store.revision({id:requestId,content:'first'})})
  assert.deepEqual(retry,first)
  payload={requestId,content:'different'}
  assert.equal((await impl({method:'POST'},{},root)).status,409)
  assert.equal((await f.store.list()).filter(x=>x.id===requestId).length,1)
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('actual BFF delete confirms exactly the removed phrase ID and preserves other phrases',async()=>{
 const f=await fixture()
 try{
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
  await f.store.replace([{id:'a/b',content:'remove me'},{id:'preserve',content:'keep me'}])
  const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
   source.slice(start,end)+';return quickRepliesApi')(f.store,()=>true,()=>({status:401}),async()=>({}),(_r,status,data)=>({status,data}),(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{})
  const target=new URL('http://fixture/api/koshop-seller/quick-replies/a%2Fb')
  const result=await impl({method:'DELETE'},{},target)
  assert.deepEqual(result,{status:200,data:{ok:true,deletedId:'a/b'}})
  assert.deepEqual(await f.store.list(),[{id:'preserve',content:'keep me'}])
  assert.equal((await impl({method:'DELETE'},{},target)).status,404)
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('conditional quick reply mutations reject stale content under the same queued storage lock',async()=>{
 const f=await fixture()
 try{
  const [a]=await f.store.replace([{id:'fixture',content:'version A'}])
  const revision=f.store.revision?.(a)
  assert.match(revision,/^"qr-[a-f0-9]{64}"$/)
  const newer=await f.store.update(a.id,'version B',undefined,revision)
  await assert.rejects(f.store.update(a.id,'stale replacement',undefined,revision),e=>e.status===412)
  await assert.rejects(f.store.remove(a.id,undefined,revision),e=>e.status===412)
  assert.deepEqual(await f.store.list(),[newer])
  const nextRevision=f.store.revision(newer)
  assert.notEqual(nextRevision,revision)
  // Both contenders use the same verified snapshot; only the first queued write wins.
  const contenders=await Promise.allSettled([
   f.store.update(a.id,'version C',undefined,nextRevision),
   f.store.update(a.id,'version D',undefined,nextRevision),
  ])
  assert.equal(contenders[0].status,'fulfilled')
  assert.equal(contenders[1].status,'rejected')
  assert.equal(contenders[1].reason.status,412)
  assert.equal((await f.store.list())[0].content,'version C')
  // Legacy clients keep the established optional-precondition contract.
  await f.store.update(a.id,'legacy update')
  assert.equal((await f.store.list())[0].content,'legacy update')
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('actual quick reply BFF exposes per-row revisions, checks If-Match, and keeps export v1 unchanged',async()=>{
 const f=await fixture()
 try{
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
  await f.store.replace([{id:'a/b',content:'version A'}])
  let payload={content:'version B'}
  const root='http://fixture/api/koshop-seller/quick-replies'
  const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
   source.slice(start,end)+';return quickRepliesApi')(f.store,()=>true,()=>({status:401}),async()=>payload,(_r,status,data)=>({status,data}),(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{})
  const invoke=(method,suffix='',condition)=>impl({method,headers:condition===undefined?{}:{'if-match':condition}},{},new URL(root+suffix))
  const list=await invoke('GET')
  const original=list.data.items[0]
  assert.match(original.revision,/^"qr-[a-f0-9]{64}"$/)
  const first=await invoke('PUT','/a%2Fb',original.revision)
  assert.equal(first.status,200)
  assert.equal(first.data.item.content,'version B')
  assert.notEqual(first.data.item.revision,original.revision)
  payload={content:'stale update'}
  assert.equal((await invoke('PUT','/a%2Fb',original.revision)).status,412)
  assert.equal((await invoke('DELETE','/a%2Fb',original.revision)).status,412)
  for(const bad of ['*','W/'+first.data.item.revision,first.data.item.revision+', '+original.revision,'invalid']){
   assert.equal((await invoke('DELETE','/a%2Fb',bad)).status,400)
  }
  const exported=await invoke('GET','/export')
  assert.deepEqual(exported.data,{version:1,items:[{id:'a/b',content:'version B'}]})
  const removed=await invoke('DELETE','/a%2Fb',first.data.item.revision)
  assert.deepEqual(removed,{status:200,data:{ok:true,deletedId:'a/b'}})
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('an import preview revision prevents replacing a library changed after confirmation',async()=>{
 const f=await fixture()
 try{
  const original=await f.store.replace([{id:'original',content:'old'}])
  const revision=f.store.libraryRevision?.(original)
  assert.match(revision,/^"qr-library-[a-f0-9]{64}"$/)
  await f.store.create('new phrase added in another tab')
  const updated=await f.store.list()
  await assert.rejects(f.store.replace([{id:'replacement',content:'import'}],undefined,revision),e=>e.status===412)
  assert.deepEqual(await f.store.list(),updated)
  const current=f.store.libraryRevision(updated)
  await f.store.replace([{id:'replacement',content:'import'}],undefined,current)
  assert.deepEqual(await f.store.list(),[{id:'replacement',content:'import'}])
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('actual quick reply import preview and conditional replace preserve newer data on stale import',async()=>{
 const f=await fixture()
 try{
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
  await f.store.replace([{id:'a',content:'old'}])
  let payload={items:[{id:'new',content:'imported'}]}
  let allowed=true
  const root='http://fixture/api/koshop-seller/quick-replies'
  const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
   source.slice(start,end)+';return quickRepliesApi')(f.store,()=>allowed,()=>({status:401}),async()=>payload,(_r,status,data)=>({status,data}),(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{})
  const invoke=(method,suffix='',condition)=>impl({method,headers:condition===undefined?{}:{'if-match':condition}},{},new URL(root+suffix))
  const preview=await invoke('GET','/import-preview')
  assert.equal(preview.status,200);assert.equal(preview.data.count,1)
  assert.match(preview.data.revision,/^"qr-library-[a-f0-9]{64}"$/)
  assert.equal(Object.hasOwn(preview.data,'items'),false)
  await f.store.update('a','changed after confirmation')
  assert.equal((await invoke('POST','/import',preview.data.revision)).status,412)
  assert.deepEqual(await f.store.list(),[{id:'a',content:'changed after confirmation'}])
  assert.equal((await invoke('POST','/import','*')).status,400)
  const next=await invoke('GET','/import-preview')
  const imported=await invoke('POST','/import',next.data.revision)
  assert.equal(imported.status,200)
  assert.deepEqual(await f.store.list(),[{id:'new',content:'imported'}])
  allowed=false
  assert.equal((await invoke('GET','/import-preview')).status,401)
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('oversized on-disk quick reply store is rejected without resetting or rewriting its data',async()=>{
 const f=await fixture()
 try{
  await f.store.list()
  const raw=JSON.stringify({items:[{id:'saved',content:'preserved'}],padding:'x'.repeat(7*1024*1024)})
  await fs.writeFile(f.file,raw)
  await assert.rejects(f.store.list(),/size|large|过大|大小/i)
  await assert.rejects(f.store.replace(['must not overwrite']),/size|large|过大|大小/i)
  assert.equal(await fs.readFile(f.file,'utf8'),raw)
  // Explicit recovery by the operator can restore readable data.
  await fs.writeFile(f.file,JSON.stringify({items:[{id:'saved',content:'restored'}]}))
  assert.deepEqual(await f.store.list(),[{id:'saved',content:'restored'}])
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('bounded quick reply storage rejects corrupt UTF-8 without silently substituting text',async()=>{
 const f=await fixture()
 try{
  await f.store.list()
  const corrupt=Buffer.concat([Buffer.from('{"items":[{"id":"saved","content":"'),Buffer.from([0xff]),Buffer.from('"}]}')])
  await fs.writeFile(f.file,corrupt)
  await assert.rejects(f.store.list(),TypeError)
  await assert.rejects(f.store.create('must not overwrite'),TypeError)
  assert.deepEqual(await fs.readFile(f.file),corrupt)
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('actual quick reply BFF returns only requested suggestions and keeps the full list contract',async()=>{
 const f=await fixture()
 try{
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function quickRepliesApi('),end=source.indexOf('await loadSessions();',start)
  const rows=Array.from({length:20},(_,i)=>({id:'id-'+i,content:'common fixture '+i}))
  await f.store.replace(rows)
  const impl=new Function('quickReplies','sellerDispatchAllowed','revokedSellerResponse','body','json','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
   source.slice(start,end)+';return quickRepliesApi')(f.store,()=>true,()=>({status:401}),async()=>({}),(_r,status,data)=>({status,data}),(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{})
  const root='http://fixture/api/koshop-seller/quick-replies'
  const limited=await impl({method:'GET'},{},new URL(root+'?keyword=common&limit=5'))
  assert.equal(limited.status,200)
  assert.deepEqual(limited.data.items.map(q=>q.id),rows.slice(0,5).map(q=>q.id))
  assert.equal((await impl({method:'GET'},{},new URL(root))).data.items.length,20)
  for(const query of ['limit=0','limit=501','limit=1e2','limit=05','limit=1&limit=2']){
   assert.equal((await impl({method:'GET'},{},new URL(root+'?'+query))).status,422)
  }
 }finally{await fs.rm(f.root,{recursive:true,force:true})}
})

test('a queued quick-reply mutation must survive both live checks and final synchronous local guard',{timeout:5000},async()=>{
 const f=await fixture()
 let calls=0,allowed=true
 const pending=deferred(),atFinal=deferred()
 const verify=async()=>{
  calls++
  if(calls===2){atFinal.resolve();await pending.promise}
 }
 const local=()=>{if(!allowed)throw Object.assign(Error('local logout'),{status:401})}
 try{
  const before=await f.store.list()
  const raw=await fs.readFile(f.file,'utf8')
  const operation=f.store.create('stale fixture',local,undefined,verify)
  const denied=assert.rejects(operation,e=>e.status===401)
  await atFinal.promise
  allowed=false;pending.resolve();await denied
  assert.equal(calls,2)
  assert.equal(await fs.readFile(f.file,'utf8'),raw)
  assert.deepEqual(await f.store.list(),before)
  assert.equal((await fs.readdir(join(f.root,'private'))).some(x=>x.endsWith('.tmp')),false)
  allowed=true
  let checks=0
  const transient=async()=>{if(++checks===2)throw Object.assign(Error('upstream unavailable'),{status:502})}
  await assert.rejects(f.store.update(before[0].id,'stale authority',local,undefined,transient),e=>e.status===502)
  assert.equal(await fs.readFile(f.file,'utf8'),raw)
  assert.deepEqual(await f.store.list(),before)
  let activeChecks=0
  const confirmed=await f.store.create('confirmed synthetic',local,undefined,async()=>{activeChecks++})
  assert.equal(activeChecks,2);assert.equal(confirmed.content,'confirmed synthetic')
 }finally{pending.resolve();await fs.rm(f.root,{recursive:true,force:true})}
})
