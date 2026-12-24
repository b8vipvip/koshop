import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('actual seller BFF keeps route dispatch canonical and rejects invalid requests without losing service',{timeout:15000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-route-boundary-'))
 let logins=0
 const upstream=http.createServer((req,res)=>{
   res.writeHead(200,{'content-type':'application/json'})
   if(req.url==='/api/v1/admin/login'){logins++;return res.end(JSON.stringify({status_code:0,data:{token:'synthetic-fixture-token'}}))}
   return res.end(JSON.stringify({status_code:0,data:{today_orders:1}}))
 })
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
 const reserve=http.createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening')
 const port=reserve.address().port;reserve.close();await once(reserve,'close')
 const prefix='/api/koshop-seller'
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
   env:{HOST:'127.0.0.1',PORT:String(port),DUJIAO_API_BASE:'http://127.0.0.1:'+upstream.address().port,SELLER_SESSION_FILE:path.join(dir,'sessions.json'),QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close');let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk)
 const request=(target,method='GET',headers={},body)=>new Promise((resolve,reject)=>{
   const req=http.request({hostname:'127.0.0.1',port,path:target,method,headers},res=>{
     let data='';res.setEncoding('utf8');res.on('data',chunk=>data+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,data:JSON.parse(data)}))
   });req.setTimeout(5000,()=>req.destroy(Error('request timeout')));req.on('error',reject);req.end(body)
 })
 try{
  await Promise.race([
   new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;if(stdout.includes('Koshop seller BFF listening'))resolve()})}),
   once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
  ])
  clearTimeout(timer)
  assert.equal((await request(prefix+'/health')).status,200)
  const body=JSON.stringify({username:'fixture',password:'synthetic'})
  const headers={'content-type':'application/json','content-length':Buffer.byteLength(body)}
  assert.equal((await request('/unrelated/auth/login','POST',headers,body)).status,404)
  assert.equal(logins,0)
  const login=await request(prefix+'/auth/login','POST',headers,body)
  assert.equal(login.status,200);assert.equal(logins,1)
  const cookie=login.headers['set-cookie'][0].split(';')[0]
  const session={cookie}
  assert.equal((await request(prefix+'/other/auth/me','GET',session)).status,404)
  assert.equal((await request('/unrelated/health')).status,404)
  assert.equal((await request(prefix+'/other/health','GET',session)).status,404)
  assert.equal((await request(prefix+'/other/auth/logout','POST',session)).status,404)
  assert.equal((await request(prefix+'/auth/me','GET',session)).status,200)
  assert.equal((await request(prefix+'/../koshop-seller/health')).status,400)
  assert.equal((await request(prefix+'/health','GET',{host:'invalid host'})).status,400)
  assert.equal((await request(prefix+'/health')).status,200)
  assert.equal((await request(prefix+'/dashboard?keyword=hello%20world','GET',session)).status,200)
  assert.equal((await request(prefix+'/auth/logout','POST',session)).status,200)
  assert.equal((await request(prefix+'/auth/me','GET',session)).status,401)
 }finally{
  clearTimeout(timer);child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
