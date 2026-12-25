import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import http from 'node:http'
import net from 'node:net'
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
test('inbound timeout defaults and headers are independently bounded by the request deadline',()=>{
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const first=source.indexOf('const boundedNumber='),last=source.indexOf('const lhcRequestTimeoutMs=',first)
 const start=source.indexOf('const bffInboundRequestTimeoutMs='),end=source.indexOf('const upstreamResponseMaxBytes=',start)
 const options=new Function('env',source.slice(first,last)+source.slice(start,end)+';return bffInboundHttpOptions')
 assert.deepEqual(options({}),{requestTimeout:120000,headersTimeout:15000,connectionsCheckingInterval:1000})
 assert.deepEqual(options({BFF_INBOUND_REQUEST_TIMEOUT_MS:'1000',BFF_INBOUND_HEADERS_TIMEOUT_MS:'999999'}),{requestTimeout:1000,headersTimeout:1000,connectionsCheckingInterval:1000})
 assert.deepEqual(options({BFF_INBOUND_REQUEST_TIMEOUT_MS:'',BFF_INBOUND_HEADERS_TIMEOUT_MS:'invalid'}),options({}))
 assert.equal(options({BFF_INBOUND_REQUEST_TIMEOUT_MS:'9999999'}).requestTimeout,300000)
 assert.match(source,/http\.createServer\(bffInboundHttpOptions,async/,'Actual BFF must use the options')
})
function partialRequest(port,payload){
 return new Promise((resolve,reject)=>{
  const client=net.createConnection({host:'127.0.0.1',port})
  let response=''
  client.setEncoding('utf8')
  client.setTimeout(5000,()=>client.destroy(Error('BFF did not close incomplete request')))
  client.once('connect',()=>client.write(payload))
  client.on('data',part=>response+=part)
  client.once('error',reject)
  client.once('close',()=>resolve(response))
 })
}
async function listen(server){
 server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port
}
test('actual BFF with deployment-style blank session TTL and response budget retains normal login and reads', {timeout:12000}, async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-config-defaults-'))
 const sessionFile=path.join(dir,'sessions.json')
 let upstreamRequests=0
 const upstream=http.createServer((req,res)=>{
  upstreamRequests++
  res.writeHead(200,{'content-type':'application/json'})
  if(req.url==='/api/v1/admin/login')return res.end(JSON.stringify({status_code:0,data:{token:'synthetic-fixture-token'}}))
  return res.end(JSON.stringify({status_code:0,data:{today_orders:1,fixture:'x'.repeat(2048)}}))
 })
 const upstreamPort=await listen(upstream)
 let port
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
   env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,
     SELLER_SESSION_FILE:sessionFile,SELLER_SESSION_TTL_SECONDS:'',SELLER_UPSTREAM_RESPONSE_MAX_BYTES:'',
     BFF_INBOUND_REQUEST_TIMEOUT_MS:'1000',BFF_INBOUND_HEADERS_TIMEOUT_MS:'1000',
     QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},
   stdio:['ignore','pipe','pipe']
 })
 const closed=once(child,'close')
 let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 try{
  await Promise.race([
   new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);resolve()}})}),
   once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
  ])
  clearTimeout(timer)
  const url='http://127.0.0.1:'+port+'/api/koshop-seller'
  const incompleteHeader=partialRequest(port,'POST /api/koshop-seller/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n')
  const incompleteBody=partialRequest(port,'POST /api/koshop-seller/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n{')
  for(const reply of await Promise.all([incompleteHeader,incompleteBody]))assert.match(reply,/^HTTP\/1\.1 408 /,'Incomplete header/body receives HTTP 408 and closes')
  assert.equal(upstreamRequests,0,'Incomplete requests must not reach upstream authentication')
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
