import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('actual BFF must not grant mapped LHC operator to a different case-distinct admin',{timeout:12000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-operator-case-'))
 const calls=[]
 const upstream=http.createServer((req,res)=>{
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:req.headers.authorization==='Bearer synthetic-token-1'?'CaseSeller':'caseseller'}}))}

  res.writeHead(200,{'content-type':'application/json'})
  if(req.url==='/api/v1/admin/login'){
   const parts=[];req.on('data',p=>parts.push(p));req.on('end',()=>{
    const username=JSON.parse(Buffer.concat(parts)).username
    const id=username==='CaseSeller'?1:2
    res.end(JSON.stringify({status_code:0,data:{token:'synthetic-token-'+id,user:{id,username},requires_totp:false}}))
   });return
  }
  if(req.url.includes('/(action)/unread')){
   calls.push(req.headers['x-koshop-operator-id'])
   return res.end(JSON.stringify({ok:true,count:0}))
  }
  res.end(JSON.stringify({status_code:0,data:{}}))
 })
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
 env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_TOKEN:'synthetic-fixture',KOSHOP_SELLER_OPERATOR_MAP:'{"CaseSeller":12}',SELLER_SESSION_FILE:path.join(dir,'sessions.json'),QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close');let port,stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 try{
  await Promise.race([
   new Promise(resolve=>{let out='';child.stdout.setEncoding('utf8').on('data',s=>{out+=s;const m=out.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(m&&+m[1]>0){port=+m[1];resolve()}})}),
   once(child,'exit').then(()=>{throw Error('BFF exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('BFF startup timeout')),5000)})
  ]);clearTimeout(timer)
  const base='http://127.0.0.1:'+port+'/api/koshop-seller'
  const login=async username=>{
   const r=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:'synthetic'}),signal:AbortSignal.timeout(3000)})
   assert.equal(r.status,200)
   return r.headers.get('set-cookie').split(';')[0]
  }
  const exact=await login('CaseSeller'),different=await login('caseseller')
  const unread=cookie=>fetch(base+'/messages/unread-count',{headers:{cookie},signal:AbortSignal.timeout(3000)})
  assert.equal((await unread(exact)).status,200)
  assert.equal((await unread(different)).status,503,'unmapped authenticated case-distinct identity cannot inherit mapped LHC operator')
  assert.deepEqual(calls,['12'],'only exact mapped principal reached LHC')
 }finally{
  clearTimeout(timer);child.kill();await closed
  upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
