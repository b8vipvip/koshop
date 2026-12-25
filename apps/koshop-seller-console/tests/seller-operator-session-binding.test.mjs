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

test('actual seller BFF binds each chat operator to the authenticated session and checks explicit login identity',{timeout:15000},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-operator-binding-'))
 const sessionFile=path.join(dir,'sessions.json')
 const old=randomUUID(),legacy=randomUUID(),matching=randomUUID(),unmapped=randomUUID()
 const fixture={username:'fixture',dujiaoToken:'synthetic-session-token',expiresAt:Math.floor(Date.now()/1000)+3600}
 await writeFile(sessionFile,JSON.stringify({[old]:{...fixture,lhcOperatorId:1},[legacy]:fixture,[matching]:{...fixture,lhcOperatorId:2},[unmapped]:{...fixture,username:'unmapped',lhcOperatorId:3}}))
 const received=[]
 let receipt={id:11,username:'fixture'}
 const upstream=http.createServer((req,res)=>{
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:'fixture'}}))}

  res.setHeader('content-type','application/json')
  if(req.url==='/api/v1/admin/login'){
   req.resume()
   return res.end(JSON.stringify({status_code:0,data:{token:'synthetic-login-token',user:receipt}}))
  }
  received.push(req.headers['x-koshop-operator-id'])
  return res.end(JSON.stringify({ok:true,count:1}))
 })
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
  env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_TOKEN:'synthetic-lhc-token',KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":2}',SELLER_SESSION_FILE:sessionFile,QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']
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
  const req=(route,id)=>fetch(base+route,{headers:{cookie:'koshop_seller_session='+id},signal:AbortSignal.timeout(5000)})
  const login=()=>fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'fixture',password:'synthetic'}),signal:AbortSignal.timeout(5000)})
  await t.test('changed and missing binding never dispatch to the new operator',async()=>{
   for(const id of [old,legacy,unmapped]){
    assert.equal((await req('/auth/me',id)).status,200)
    const before=received.length
    const response=await req('/messages/unread-count',id)
    assert.equal(response.status,503)
    assert.equal((await response.json()).ok,false)
    assert.equal(received.length,before)
   }
  })
  await t.test('matching old binding and newly authenticated binding still work',async()=>{
   assert.equal((await req('/messages/unread-count',matching)).status,200)
   assert.equal(received.at(-1),'2')
   const response=await login()
   assert.equal(response.status,200)
   const id=response.headers.get('set-cookie').split(';')[0].split('=')[1]
   assert.equal(JSON.parse(await readFile(sessionFile,'utf8'))[id].lhcOperatorId,2)
   assert.equal((await req('/messages/unread-count',id)).status,200)
   assert.equal(received.at(-1),'2')
  })
  await t.test('conflicting or malformed explicit upstream account receipt cannot issue a session',async()=>{
   for(const value of [{id:12,username:'another-account'},{id:11,username:'Fixture'},null,{},[]]){
    receipt=value
    const before=Object.keys(JSON.parse(await readFile(sessionFile,'utf8'))).length
    const response=await login()
    assert.equal(response.status,502)
    assert.equal(response.headers.get('set-cookie'),null)
    assert.equal(Object.keys(JSON.parse(await readFile(sessionFile,'utf8'))).length,before)
   }
  })
 }finally{clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})}
})
