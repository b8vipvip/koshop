import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('actual BFF consults current Dujiao identity before dispatching chat',{timeout:15000},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-current-seller-'))
 const sessionFile=path.join(dir,'sessions.json')
 const modes=['valid','revoked','outage','renamed','malformed','write-revoked','checking-logout','read-revoked','write-committed','old-api',...Array.from({length:16},(_,i)=>'parallel-'+i)]
 const ids=Object.fromEntries(modes.map(mode=>[mode,randomUUID()]))
 await writeFile(sessionFile,JSON.stringify(Object.fromEntries(modes.map(mode=>[ids[mode],{username:'fixture',dujiaoToken:'synthetic-'+mode,lhcOperatorId:2,expiresAt:Math.floor(Date.now()/1000)+3600}]))))
 const received=[];let recovered=false,authorities=0
 const changed=new Set()
 const pending=new Map()
 const held=(key,res,body)=>{
   pending.get(key)?.resolve(()=>res.end(JSON.stringify(body)))
 }
 const hold=key=>new Promise(resolve=>pending.set(key,{resolve}))

 const upstream=http.createServer((req,res)=>{
  res.setHeader('content-type','application/json')
  if(req.url==='/api/v1/admin/session-authority'){
   authorities++;const mode=req.headers.authorization?.replace('Bearer synthetic-','')
   if(mode==='old-api'){res.statusCode=404;return res.end(JSON.stringify({status_code:404,data:null}))}
   if(mode==='checking-logout')return held(mode,res,{status_code:0,data:{admin_id:'7',username:'fixture'}})
   if(mode==='revoked'||mode==='write-revoked'||changed.has(mode))return res.end(JSON.stringify({status_code:401,data:null}))
   if(mode==='outage'&&!recovered){res.statusCode=503;return res.end(JSON.stringify({status_code:500,data:null}))}
   if(mode==='malformed')return res.end(JSON.stringify({status_code:0,data:{}}))
   return res.end(JSON.stringify({status_code:0,data:{admin_id:'7',username:mode==='renamed'?'other':'fixture'}}))
  }
  received.push(req.method+' '+req.url)
  req.resume()
  for(const mode of ['read-revoked','write-committed']){
   if(req.url.includes('fixture='+mode))return held(mode,res,{ok:true,count:1,fixture:'synthetic-result'})
  }
  if(req.url.includes('/(action)/conversation/'))return res.end(JSON.stringify({ok:true,conversation:{id:7,context:{}}}))
  return res.end(JSON.stringify({ok:true,count:1}))
 })
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
  env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_TOKEN:'synthetic-lhc',KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":2}',SELLER_SESSION_FILE:sessionFile,QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']
 })
 const closed=once(child,'close');let port,stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 try{
  await Promise.race([
   new Promise(resolve=>{let out='';child.stdout.setEncoding('utf8').on('data',s=>{out+=s;const m=out.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(m&&+m[1]>0){port=+m[1];resolve()}})}),
   once(child,'exit').then(()=>{throw Error('BFF exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('BFF start timeout')),5000)})
  ]);clearTimeout(timer)
  const base='http://127.0.0.1:'+port+'/api/koshop-seller'
  const req=(mode,route='/messages/unread-count',method='GET',payload)=>fetch(base+route,{method,headers:{cookie:'koshop_seller_session='+ids[mode],...(payload?{'content-type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(5000)})
  await t.test('active identity has normal authorized chat access',async()=>{assert.equal((await req('valid')).status,200);assert.equal(received.length,1)})
  for(const [mode,status,revoked] of [['revoked',401,true],['outage',502,false],['renamed',401,true],['malformed',502,false],['write-revoked',401,true],['old-api',502,false]]){
   await t.test(mode+' does not dispatch chat',async()=>{
    const before=received.length
    const route=mode==='write-revoked'?'/messages/conversations/7/messages':mode==='renamed'?'/messages/conversations/7/context':undefined
    const response=await req(mode,route,mode==='write-revoked'?'POST':'GET',mode==='write-revoked'?{message:'synthetic'}:undefined)
    assert.equal(response.status,status)
    assert.equal(received.length,before)
    const persisted=JSON.parse(await readFile(sessionFile,'utf8'))
    assert.equal(Boolean(persisted[ids[mode]]),!revoked)
   })
  }
  await t.test('temporary authority outage recovers without re-login',async()=>{recovered=true;assert.equal((await req('outage')).status,200)})
  await t.test('8/16 independent synthetic sessions each revalidate every chat read',async()=>{
   for(const n of [8,16]){
    const before=received.length,beforeAuthority=authorities,started=performance.now()
    const responses=await Promise.all(Array.from({length:n},(_,i)=>req('parallel-'+i)))
    assert.deepEqual(responses.map(response=>response.status),Array(n).fill(200))
    await Promise.all(responses.map(response=>response.json()))
    assert.equal(received.length-before,n)
    assert.equal(authorities-beforeAuthority,2*n,'check each read at dispatch and before release')
    t.diagnostic('isolated loopback '+n+' concurrent requests: '+(performance.now()-started).toFixed(1)+' ms, no real DB/production load')
   }
  })

  await t.test('local logout while authority lookup is held prevents LHC dispatch',async()=>{
   const before=received.length, arrived=hold('checking-logout')
   const response=req('checking-logout')
   const release=await arrived
   assert.equal((await req('checking-logout','/auth/logout','POST')).status,200)
   release()
   assert.equal((await response).status,401)
   assert.equal(received.length,before)
   assert.equal(Boolean(JSON.parse(await readFile(sessionFile,'utf8'))[ids['checking-logout']]),false)
  })
  await t.test('remote revoke while reading LHC suppresses delayed content',async()=>{
   const arrived=hold('read-revoked')
   const response=req('read-revoked','/messages/unread-count?fixture=read-revoked')
   const release=await arrived;changed.add('read-revoked');release()
   const result=await response
   assert.equal(result.status,401)
   assert.equal((await result.json()).fixture,undefined)
   assert.equal(Boolean(JSON.parse(await readFile(sessionFile,'utf8'))[ids['read-revoked']]),false)
  })
  await t.test('upstream revoke after physical write dispatch preserves committed outcome',async()=>{
   const arrived=hold('write-committed')
   const response=req('write-committed','/messages/conversations/7/messages?fixture=write-committed','POST',{message:'synthetic'})
   const release=await arrived;changed.add('write-committed');release()
   const result=await response
   assert.equal(result.status,200)
   assert.equal((await result.json()).fixture,'synthetic-result')
   assert.equal((await req('write-committed')).status,401)
  })

 }finally{clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})}
})
