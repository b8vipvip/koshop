import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('actual BFF issues current stable pending scope and fences old account dispatches',{timeout:15000},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-pending-scope-'))
 const modes=['a','a-again','b','other-operator','missing-map','bad-id','outage','late-read','late-write','late-preview']
 const ids=Object.fromEntries(modes.map(mode=>[mode,randomUUID()]))
 const adminIds={a:'9007199254740993','a-again':'9007199254740993',b:'9007199254740994','other-operator':'9007199254740993','missing-map':'20','bad-id':'18446744073709551616',outage:'19','late-read':'9007199254740993','late-write':'9007199254740993','late-preview':'9007199254740993'}
 const usernames=Object.fromEntries(modes.map(mode=>[mode,mode==='other-operator'?'alternate':mode==='missing-map'?'unbound':'fixture']))
 const sessions=Object.fromEntries(modes.map(mode=>[ids[mode],{username:usernames[mode],dujiaoToken:'synthetic-'+mode,lhcOperatorId:mode==='other-operator'?3:mode==='missing-map'?null:2,expiresAt:Math.floor(Date.now()/1000)+3600}]))
 const sf=path.join(dir,'sessions.json');await writeFile(sf,JSON.stringify(sessions))
 const dispatches=[],holds=new Map()
 let recover=false
 const upstream=http.createServer((req,res)=>{
  res.setHeader('content-type','application/json')
  if(req.url==='/api/v1/admin/session-authority'){
   const mode=req.headers.authorization?.replace('Bearer synthetic-','')
   if(mode==='outage'&&!recover){res.statusCode=503;return res.end(JSON.stringify({status_code:500,data:null}))}
   return res.end(JSON.stringify({status_code:0,data:{admin_id:adminIds[mode],username:usernames[mode]}}))
  }
  dispatches.push({method:req.method,url:req.url,scope:req.headers['x-koshop-seller-pending-scope']})
  req.resume()
  if(req.url.includes('fixture=late-read'))return holds.get('late-read')?.(()=>res.end(JSON.stringify({ok:true,status:'committed',message:{id:17,content:'synthetic prior receipt'}})))
  if(req.url.includes('fixture=late-preview'))return holds.get('late-preview')?.(()=>res.end(JSON.stringify({ok:true,items:[{id:23,content:'synthetic old preview'}]})))
  if(req.url.includes('fixture=late-write'))return holds.get('late-write')?.(()=>res.end(JSON.stringify({ok:true,message:{id:19,content:'synthetic accepted write'}})))
  res.end(JSON.stringify({ok:true,status:'committed',message:{id:1,content:'synthetic'}}))
 })
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_TOKEN:'synthetic-lhc',KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":2,"alternate":3}',SELLER_SESSION_FILE:sf,QUICK_REPLIES_FILE:path.join(dir,'quick.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close');let port,stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 try{
  await Promise.race([new Promise(resolve=>{let out='';child.stdout.setEncoding('utf8').on('data',s=>{out+=s;const m=out.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)/);if(m){port=+m[1];resolve()}})}),once(child,'exit').then(()=>{throw Error(stderr)}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('BFF start timeout')),5000)})]);clearTimeout(timer)
  const base='http://127.0.0.1:'+port+'/api/koshop-seller'
  const req=(mode,route='/messages/pending-scope',method='GET',scope)=>fetch(base+route,{method,headers:{...(mode?{cookie:'koshop_seller_session='+ids[mode]}:{}),...(scope!==undefined?{'x-koshop-seller-pending-scope':scope}:{}),...(method==='POST'?{'content-type':'application/json'}:{})},body:method==='POST'?JSON.stringify({content:'synthetic',requestId:'synthetic-request-0001'}):undefined,signal:AbortSignal.timeout(5000)})
  const obtain=async mode=>{const r=await req(mode);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');const j=await r.json();assert.deepEqual(Object.keys(j).sort(),['ok','scope']);assert.match(j.scope,/^[a-f0-9]{64}$/);return j.scope}
  let a,b
  await t.test('stable identity separates same username with distinct large exact Admin IDs and native operator remaps',async()=>{
   a=await obtain('a');b=await obtain('b');assert.notEqual(a,b)
   assert.equal(await obtain('a-again'),a)
   assert.notEqual(await obtain('other-operator'),a)
   assert.equal(dispatches.length,0)
  })
  await t.test('unauthenticated, unbound, malformed, unavailable and incorrect method never issue a scope',async()=>{
   for(const [mode,status] of [[null,401],['missing-map',503],['bad-id',502],['outage',502]]){
    const r=await req(mode);assert.equal(r.status,status);assert.equal((await r.json()).scope,undefined)
   }
   assert.equal((await req('a','/messages/pending-scope','POST')).status,405)
   recover=true;assert.match(await obtain('outage'),/^[a-f0-9]{64}$/)
   assert.equal(dispatches.length,0)
  })
  await t.test('wrong, malformed, old same-name and concurrent remap proof never dispatch physical message or receipt lookup',async()=>{
   const targets=[['/messages/conversations/7/messages','POST'],['/messages/conversations/7/send-status?kind=text&requestId=synthetic-request-0001','GET'],['/messages/conversations/7/messages?after_id=6&limit=1','GET']]
   for(const [route,method] of targets)for(const [mode,scope] of [['b',a],['a',b],['other-operator',a],['a','malformed']]){
    const r=await req(mode,route,method,scope);assert.equal(r.status,409);assert.equal(r.headers.get('x-koshop-seller-pending-scope-changed'),'1');assert.equal((await r.json()).message?.includes('synthetic'),false)
   }
   assert.equal(dispatches.length,0)
   assert.equal((await req('a',targets[0][0],'POST',a)).status,200)
   assert.equal((await req('b',targets[1][0],'GET',b)).status,200)
   assert.equal((await req('a',targets[1][0],'GET')).status,200,'old clients still use existing auth contract')
   assert.equal((await req('a',targets[2][0],'GET',a)).status,200,'valid exact pending scope may preview authorized message history')
   assert.equal(dispatches.length,4)
   assert.ok(dispatches.every(x=>x.scope===undefined),'internal proof header not relayed')
  })
  await t.test('preview scope changing while old message is read prevents returning the old preview',async()=>{
   const scope=await obtain('late-preview')
   const arrived=new Promise(resolve=>holds.set('late-preview',resolve))
   const pending=req('late-preview','/messages/conversations/7/messages?after_id=22&limit=1&fixture=late-preview','GET',scope)
   const release=await arrived;adminIds['late-preview']='9007199254740994';release()
   const result=await pending;assert.equal(result.status,409);assert.equal(result.headers.get('x-koshop-seller-pending-scope-changed'),'1')
   assert.equal((await result.json()).items,undefined)
  })
  await t.test('same-name principal changed during receipt lookup cannot disclose old result; dispatched committed mutation keeps outcome',async()=>{
   const route='/messages/conversations/7/send-status?kind=text&requestId=synthetic-request-0001&fixture=late-read'
   const scope=await obtain('late-read')
   const arrived=new Promise(resolve=>holds.set('late-read',resolve))
   const pending=req('late-read',route,'GET',scope)
   const release=await arrived;adminIds['late-read']='9007199254740994';release()
   const r=await pending;assert.equal(r.status,409);assert.equal(r.headers.get('x-koshop-seller-pending-scope-changed'),'1');assert.equal((await r.json()).message?.includes('synthetic prior receipt'),false)
   const writeScope=await obtain('late-write')
   const writing=new Promise(resolve=>holds.set('late-write',resolve))
   const write=req('late-write','/messages/conversations/7/messages?fixture=late-write','POST',writeScope)
   const commit=await writing;adminIds['late-write']='9007199254740994';commit()
   const result=await write;assert.equal(result.status,200);assert.equal((await result.json()).message.id,19)
   assert.equal((await req('late-write','/messages/conversations/7/messages','POST',writeScope)).status,409)
  })
 }finally{clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})}
})

