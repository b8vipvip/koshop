import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('actual BFF bounds total in-flight upload buffers and recovers on upstream completion',{timeout:16000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-upload-budget-'))
 const waiting=[];let uploads=0,arrival,firstArrival
 const firstArrived=new Promise(resolve=>{firstArrival=resolve})
 const twoArrived=new Promise(resolve=>{arrival=resolve})
 const upstream=http.createServer((req,res)=>{
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:'fixture'}}))}

  if(req.url==='/api/v1/admin/login'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{token:'synthetic-fixture-token'}}))}
  let bytes=0;req.on('data',data=>bytes+=data.length)
  req.on('end',()=>{
   if(!req.url.includes('/(action)/upload/')){res.writeHead(404);return res.end('{}')}
   uploads++
   const release=()=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,bytes}))}
   if(uploads<=2){waiting.push(release);if(uploads===1)firstArrival();if(uploads===2)arrival()}
   else if(uploads===4||uploads===5){res.writeHead(200,{'content-type':'application/json'});res.end('invalid upstream response')}
   else release()
  })
 })
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
 env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_BASE:'http://127.0.0.1:'+upstream.address().port,LHC_API_TOKEN:'fixture-token',KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":7}',SELLER_SESSION_FILE:path.join(dir,'sessions.json'),QUICK_REPLIES_FILE:path.join(dir,'replies.json'),LHC_UPLOAD_MAX_BYTES:'1024',BFF_UPLOAD_BUFFER_BUDGET_BYTES:'2048',LHC_REQUEST_TIMEOUT_MS:'1000',LHC_UPLOAD_TIMEOUT_MS:'8000',NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close');let port,stderr='',timer,waitTimer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 const started=Promise.race([
 new Promise(resolve=>{let out='';child.stdout.setEncoding('utf8').on('data',s=>{out+=s;const m=out.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(m&&+m[1]>0){port=+m[1];resolve()}})}),
 once(child,'exit').then(()=>{throw Error('BFF exited: '+stderr)}),
 new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('BFF start timeout')),5000)})
 ])
 let first,second
 try{
  await started;clearTimeout(timer)
  const base='http://127.0.0.1:'+port+'/api/koshop-seller'
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'fixture',password:'synthetic'}),signal:AbortSignal.timeout(5000)})
  assert.equal(login.status,200)
  const cookie=login.headers.get('set-cookie').split(';')[0]
  const upload=()=>fetch(base+'/messages/conversations/1/upload',{method:'POST',headers:{cookie,'content-type':'multipart/form-data; boundary=synthetic'},body:Buffer.alloc(1024,1),signal:AbortSignal.timeout(7000)})
  first=upload();first.catch(()=>{})
  await Promise.race([firstArrived,new Promise((_,rej)=>{waitTimer=setTimeout(()=>rej(Error('first upload did not arrive')),4000)})]);clearTimeout(waitTimer)
  second=upload();second.catch(()=>{})
  await Promise.race([twoArrived,new Promise((_,rej)=>{waitTimer=setTimeout(()=>rej(Error('first uploads did not arrive')),4000)})]);clearTimeout(waitTimer)
  const excess=await upload()
  const excessBody=await excess.json()
  assert.equal(excess.status,503,'third upload must be rejected before upstream')
  assert.equal(excess.headers.get('connection'),'close')
  assert.equal(excessBody.ok,false)
  assert.equal(uploads,2,'overload never dispatches a write')
  waiting.shift()()
  assert.equal((await first).status,200)
  const after=await upload()
  assert.equal(after.status,200,'completed upload releases its reserved buffer')
  assert.equal((await after.json()).bytes,1024)
  assert.equal(uploads,3)
  waiting.shift()()
  assert.equal((await second).status,200)
  for(let i=0;i<2;i++){
    const failed=await upload()
    assert.equal(failed.status,502)
    await failed.json()
  }
  const afterFailures=await upload()
  assert.equal(afterFailures.status,200,'upstream failures must release their accounted capacity')
  assert.equal(uploads,6)
 }finally{
  clearTimeout(timer);clearTimeout(waitTimer)
  for(const release of waiting)release()
  child.kill();await closed
  await Promise.allSettled([first,second].filter(Boolean))
  upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
