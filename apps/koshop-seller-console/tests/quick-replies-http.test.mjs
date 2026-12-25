import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

async function listen(server){
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 return server.address().port
}

test('actual seller HTTP BFF rejects stale quick reply edits, deletes and library imports across two bound sessions',{timeout:15000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-quick-http-'))
 const sessionFile=path.join(dir,'sessions.json')
 const a=randomUUID(),b=randomUUID(),now=Math.floor(Date.now()/1000)
 await writeFile(sessionFile,JSON.stringify(Object.fromEntries([a,b].map((id,i)=>[id,{
  username:'fixture-seller',dujiaoToken:'fixture-'+i,createdAt:now,updatedAt:now,expiresAt:now+3600
 }]))))
 let upstreamCalls=0
 const unexpected=[]
 const upstream=http.createServer((req,res)=>{
  upstreamCalls++
  if(req.url!=='/api/v1/admin/session-authority'){unexpected.push(req.url);res.writeHead(500);return res.end()}
  res.setHeader('content-type','application/json')
  res.end(JSON.stringify({status_code:0,data:{admin_id:'7',username:'fixture-seller'}}))
 })
 const upstreamPort=await listen(upstream)
  let port
 
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
  env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,SELLER_SESSION_FILE:sessionFile,
   QUICK_REPLIES_FILE:path.join(dir,'quick-replies.json'),NO_PROXY:'127.0.0.1'},
  stdio:['ignore','pipe','pipe']
 })
 const closed=once(child,'close')
 let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 let origin;const root='/api/koshop-seller',quick='/quick-replies'
 async function request(cookie,route,{binding,method='GET',body,revision}={}){
  const response=await fetch(origin+root+route,{
   method,headers:{cookie:'koshop_seller_session='+cookie,
    ...(binding?{'x-koshop-seller-session-binding':binding}:{}),
    ...(revision?{'if-match':revision}:{}),
    ...(method==='GET'?{}:{origin,'sec-fetch-site':'same-origin'}),
    ...(body!==undefined?{'content-type':'application/json'}:{})},
   body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)
  })
  return {status:response.status,headers:response.headers,data:await response.json()}
 }
 try{
  await Promise.race([
   new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);origin='http://127.0.0.1:'+port;resolve()}})}),
   once(child,'exit').then(()=>{throw Error('Fixture BFF exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
  ])
  clearTimeout(timer)
  const authA=await request(a,'/auth/me'),authB=await request(b,'/auth/me')
  assert.equal(authA.status,200);assert.equal(authB.status,200)
  const bindingA=authA.data.sessionBinding,bindingB=authB.data.sessionBinding
  assert.notEqual(bindingA,bindingB)
  const listA=await request(a,quick,{binding:bindingA}),listB=await request(b,quick,{binding:bindingB})
  assert.equal(listA.status,200);assert.deepEqual(listB.data.items,listA.data.items)
  const old=listA.data.items[0],target=quick+'/'+encodeURIComponent(old.id)
  assert.match(old.revision,/^"qr-[a-f0-9]{64}"$/)
  const updated=await request(b,target,{binding:bindingB,method:'PUT',body:{content:'newer fixture reply'},revision:old.revision})
  assert.equal(updated.status,200);assert.notEqual(updated.data.item.revision,old.revision)
  assert.equal((await request(a,target,{binding:bindingA,method:'PUT',body:{content:'stale fixture reply'},revision:old.revision})).status,412)
  assert.equal((await request(a,target,{binding:bindingA,method:'DELETE',revision:old.revision})).status,412)
  const preview=await request(a,quick+'/import-preview',{binding:bindingA})
  assert.equal(preview.status,200);assert.equal(preview.data.count,1)
  assert.match(preview.data.revision,/^"qr-library-[a-f0-9]{64}"$/)
  const created=await request(b,quick,{binding:bindingB,method:'POST',body:{content:'added fixture reply',requestId:randomUUID()}})
  assert.equal(created.status,201)
  assert.equal((await request(a,quick+'/import',{binding:bindingA,method:'POST',body:{items:['stale import']},revision:preview.data.revision})).status,412)
  const fresh=(await request(b,quick,{binding:bindingB})).data.items
  assert.deepEqual(fresh.map(q=>q.content),['newer fixture reply','added fixture reply'])
  assert.equal((await request(b,target,{binding:bindingA,method:'DELETE',revision:updated.data.item.revision})).status,409)
  const current=await request(b,quick+'/import-preview',{binding:bindingB})
  const replaced=await request(b,quick+'/import',{binding:bindingB,method:'POST',body:{items:[{id:'fixture-import',content:'intentional replacement'}]},revision:current.data.revision})
  assert.equal(replaced.status,200)
  const exported=await request(b,quick+'/export',{binding:bindingB})
  assert.deepEqual(exported.data,{version:1,items:[{id:'fixture-import',content:'intentional replacement'}]})
  assert.ok(upstreamCalls>=2,'quick reply requests verify present upstream identity')
  assert.deepEqual(unexpected,[],'only self-principal authority reads go upstream; phrase data remains local')
 }finally{
  clearTimeout(timer);child.kill();await closed
  upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))
  await rm(dir,{recursive:true,force:true})
 }
})

test('actual BFF quick-reply data and mutations require current upstream seller authority',{timeout:15000},async(t)=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-quick-authority-'))
 const sessionFile=path.join(dir,'sessions.json'),quickFile=path.join(dir,'quick-replies.json')
 const modes=['active','revoked','outage','renamed','malformed','commit-denied','read-denied']
 const ids=Object.fromEntries(modes.map(m=>[m,randomUUID()]))
 const now=Math.floor(Date.now()/1000)
 await writeFile(sessionFile,JSON.stringify(Object.fromEntries(modes.map(mode=>[ids[mode],{
  username:'fixture-seller',dujiaoToken:'synthetic-'+mode,createdAt:now,expiresAt:now+3600
 }]))))
 const initial={items:[{id:'fixture-1',content:'original synthetic phrase'}]}
 await writeFile(quickFile,JSON.stringify(initial))
 const counts=new Map()
 let restored=false
 const upstream=http.createServer((req,res)=>{
  if(req.url!=='/api/v1/admin/session-authority'){res.writeHead(404);return res.end('{}')}
  const mode=req.headers.authorization?.replace('Bearer synthetic-','')
  counts.set(mode,(counts.get(mode)||0)+1)
  res.setHeader('content-type','application/json')
  if(mode==='revoked'||(['commit-denied','read-denied'].includes(mode)&&counts.get(mode)>1))return res.end(JSON.stringify({status_code:401,data:null}))
  if(mode==='outage'&&!restored){res.statusCode=503;return res.end(JSON.stringify({status_code:500,data:null}))}
  if(mode==='malformed')return res.end(JSON.stringify({status_code:0,data:{}}))
  return res.end(JSON.stringify({status_code:0,data:{admin_id:'7',username:mode==='renamed'?'wrong':'fixture-seller'}}))
 })
 const upstreamPort=await listen(upstream)
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
  env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,SELLER_SESSION_FILE:sessionFile,QUICK_REPLIES_FILE:quickFile,NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close');let origin,stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 try{
  await Promise.race([
   new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const m=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(m&&+m[1]>0){origin='http://127.0.0.1:'+m[1]+'/api/koshop-seller';resolve()}})}),
   once(child,'exit').then(()=>{throw Error('BFF exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('BFF startup timeout')),5000)})
  ]);clearTimeout(timer)
  const req=(mode,route='/quick-replies',method='GET',body)=>fetch(origin+route,{method,headers:{cookie:'koshop_seller_session='+ids[mode],...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(8000)})
  const onDisk=async()=>JSON.parse(await readFile(quickFile,'utf8'))
  await t.test('valid current seller reads the shared reply library',async()=>{
   const result=await req('active')
   assert.equal(result.status,200)
   assert.equal((await result.json()).items[0].content,initial.items[0].content)
  })
  await t.test('revoked, renamed, outage and malformed authority do not leak local replies',async()=>{
   for(const [mode,status] of [['revoked',401],['renamed',401],['outage',502],['malformed',502]]){
    const result=await req(mode,'/quick-replies/export')
    assert.equal(result.status,status)
    assert.equal((await result.json()).items,undefined)
    assert.deepEqual(await onDisk(),initial)
   }
  })
  await t.test('revoked seller cannot mutate and a transient outage retains exact same session',async()=>{
   for(const [route,method,body] of [['/quick-replies','POST',{content:'forbidden'}],['/quick-replies/fixture-1','PUT',{content:'forbidden'}],['/quick-replies/fixture-1','DELETE'],['/quick-replies/import','POST',{items:['forbidden']}]]){
    assert.equal((await req('revoked',route,method,body)).status,401)
   }
   assert.deepEqual(await onDisk(),initial)
   restored=true
   assert.equal((await req('outage')).status,200)
   assert.ok(JSON.parse(await readFile(sessionFile,'utf8'))[ids.outage])
  })
  await t.test('authority revoked after local read suppresses any delivered phrase data',async()=>{
   const result=await req('read-denied')
   assert.equal(result.status,401)
   assert.equal((await result.json()).items,undefined)
   assert.equal(counts.get('read-denied'),2)
  })
  await t.test('authority revoked at final reversible storage boundary never replaces library',async()=>{
   const result=await req('commit-denied','/quick-replies','POST',{content:'must not persist'})
   assert.equal(result.status,401)
   assert.deepEqual(await onDisk(),initial)
   assert.equal(counts.get('commit-denied'),2)
  })
  await t.test('current authorized mutation still publishes confirmed result',async()=>{
   const result=await req('active','/quick-replies','POST',{content:'authorized fixture'})
   assert.equal(result.status,201)
   assert.equal((await onDisk()).items.at(-1).content,'authorized fixture')
  })
 }finally{clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})}
})
