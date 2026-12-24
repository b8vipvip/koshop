import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('blank optional numeric config uses documented defaults and dependent bounds',()=>{
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf('const boundedNumber='),end=source.indexOf('const lhcRequestTimeoutMs=',start)
 assert.ok(start>=0&&end>start)
 const bounded=new Function(source.slice(start,end)+';return boundedNumber')()
 for(const absent of [undefined,null,'','  ','NaN','0x10','2.5',false,[],Infinity,'999999999999999999999']){
   assert.equal(bounded(absent,604800,60,2592000),604800)
 }
 assert.equal(bounded('0',604800,60,2592000),60)
 assert.equal(bounded('900',604800,60,2592000),900)
 assert.equal(bounded('9999999',604800,60,2592000),2592000)
 assert.equal(bounded('',65000,120000,300000),120000)
})
async function listen(server){
 server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port
}
test('actual BFF with deployment-style blank session TTL and response budget retains normal login and reads', {timeout:12000}, async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-config-defaults-'))
 const sessionFile=path.join(dir,'sessions.json')
 const upstream=http.createServer((req,res)=>{
  res.writeHead(200,{'content-type':'application/json'})
  if(req.url==='/api/v1/admin/login')return res.end(JSON.stringify({status_code:0,data:{token:'synthetic-fixture-token'}}))
  return res.end(JSON.stringify({status_code:0,data:{today_orders:1,fixture:'x'.repeat(2048)}}))
 })
 const upstreamPort=await listen(upstream)
 const reserve=http.createServer(),port=await listen(reserve);reserve.close();await once(reserve,'close')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
   env:{HOST:'127.0.0.1',PORT:String(port),DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,
     SELLER_SESSION_FILE:sessionFile,SELLER_SESSION_TTL_SECONDS:'',SELLER_UPSTREAM_RESPONSE_MAX_BYTES:'',
     QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},
   stdio:['ignore','pipe','pipe']
 })
 const closed=once(child,'close')
 let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 try{
  await Promise.race([
   new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;if(stdout.includes('Koshop seller BFF listening'))resolve()})}),
   once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
  ])
  clearTimeout(timer)
  const url='http://127.0.0.1:'+port+'/api/koshop-seller'
  const now=Math.floor(Date.now()/1000)
  const login=await fetch(url+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:'{"username":"fixture","password":"synthetic"}',signal:AbortSignal.timeout(5000)})
  assert.equal(login.status,200)
  const cookie=login.headers.get('set-cookie')
  assert.match(cookie,/Max-Age=604800(?:;|$)/,'blank TTL is not a one-minute session')
  const stored=JSON.parse(await readFile(sessionFile,'utf8'))
  assert.equal(Object.keys(stored).length,1)
  assert.ok(Object.values(stored)[0].expiresAt>=now+604800)
  const dashboard=await fetch(url+'/dashboard',{headers:{cookie:cookie.split(';')[0]},signal:AbortSignal.timeout(5000)})
  assert.equal(dashboard.status,200,'blank response budget must not become a 1KiB cap')
  assert.equal((await dashboard.json()).data.todayOrders,1)
 }finally{
  clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
