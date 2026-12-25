import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import {once} from 'node:events'
import {randomUUID,createHash} from 'node:crypto'
import {mkdtemp,writeFile,chmod,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {validateSellerHttpConfig,readPrivateSellerHttpConfig,runSellerHttpBenchmark} from './benchmark-seller-http.mjs'

const cookies=Array.from({length:16},()=> 'koshop_seller_session='+randomUUID())
const sourceCommit='a'.repeat(40)
const binding=cookie=>createHash('sha256').update('koshop-seller-view-v1:').update(cookie.split('=')[1]).digest('hex')
const raw=(baseUrl='http://127.0.0.1:1234')=>({baseUrl,sourceCommit,sessionCookies:cookies,iterations:2,intervalMs:2500,timeoutMs:2000})
test('configuration requires 16 distinct authorized test sessions, full SHA, HTTPS or loopback and bounded cadence',()=>{
 assert.equal(validateSellerHttpConfig(raw()).cookies.length,16)
 for(const invalid of [
   {...raw(),sessionCookies:cookies.slice(0,8)}, {...raw(),sessionCookies:Array(16).fill(cookies[0])},
   {...raw(),sessionCookies:[...cookies.slice(0,15),'invalid']},{...raw(),sourceCommit:'main'},
   raw('http://external.invalid'),raw('https://fixture:fixture@external.invalid'),raw('https://external.invalid/path'),
   {...raw(),iterations:1000},{...raw(),intervalMs:1},{...raw(),timeoutMs:50000},{...raw(),pairedPolls:'true'}
 ])assert.throws(()=>validateSellerHttpConfig(invalid))
})
test('private configuration refuses readable or symlinked files',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'koshop-http-config-'))
 try{
   const path=join(dir,'fixture.json')
   await writeFile(path,JSON.stringify(raw()),{mode:0o600})
   assert.equal((await readPrivateSellerHttpConfig(path)).cookies.length,16)
   await chmod(path,0o644)
   await assert.rejects(readPrivateSellerHttpConfig(path))
   await chmod(path,0o600)
   const link=join(dir,'alias.json')
   await symlink(path,link)
   await assert.rejects(readPrivateSellerHttpConfig(link))
 }finally{await rm(dir,{recursive:true,force:true})}
})
async function withFixture(run,mode='normal'){
 const calls=[]
 let active=0,maxActive=0
 const server=http.createServer((req,res)=>{
   active++;maxActive=Math.max(maxActive,active)
   res.on('finish',()=>active--)
   const pathname=new URL(req.url,'http://127.0.0.1').pathname
   const cookie=req.headers.cookie
   calls.push({method:req.method,pathname,cookie,validBinding:req.headers['x-koshop-seller-session-binding']===binding(cookie||'')})
   setTimeout(()=>{
     res.setHeader('content-type','application/json')
     if(!cookies.includes(cookie)){res.statusCode=401;return res.end('{"ok":false}')}
     if(pathname.endsWith('/auth/me'))return res.end(JSON.stringify({ok:true,sessionBinding:mode==='bad-auth'?'bad':binding(cookie),user:mode==='bad-auth-user'?null:{username:'private-fixture-user'}}))
     if(pathname.endsWith('/unread-count')){
       if(mode==='redirect'){res.statusCode=302;res.setHeader('location','/unexpected');return res.end()}
       if(mode==='oversize'){return res.end(JSON.stringify({ok:true,private:'x'.repeat(2*1024*1024)}))}
       if(mode==='invalid'){return res.end(JSON.stringify({ok:true,count:'1',private:'private-fixture-message'}))}
       return res.end(JSON.stringify({ok:true,count:1}))
     }
     if(pathname.endsWith('/conversations')){
       const items=mode==='duplicate-list'?[{id:1},{id:'1'}]:mode==='unsafe-list'?[{id:'9007199254740993'}]:mode==='bad-field'?[{id:1,buyerName:[]}]:[{id:1,buyerName:'private-fixture-message'}]
       const availableTotal=mode==='partial-page'?items.length+1:items.length
       return res.end(JSON.stringify({ok:true,items,pagination:{page:1,pageSize:100,candidateLimit:100,total:availableTotal,availableTotal,truncated:false}}))
     }
     res.statusCode=404;return res.end('{"ok":false}')
   },5)
 })
 server.listen(0,'127.0.0.1');await once(server,'listening')
 try {await run(validateSellerHttpConfig(raw('http://127.0.0.1:'+server.address().port)),calls,()=>maxActive)}
 finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
}
test('actual loopback HTTP fixture measures bounded 8/16 polls without serializing private data',async()=>{
 await withFixture(async(config,calls,maxActive)=>{
   const report=await runSellerHttpBenchmark(config,{sleep:async()=>{}})
   assert.equal(report.passed,true)
   assert.equal(report.authPreflight.succeeded,16)
   assert.deepEqual(report.scenarios.map(x=>[x.clients,x.unread.attempted,x.conversations.attempted]),[[8,16,16],[16,32,32]])
   assert.ok(maxActive()<=16)
   assert.equal(calls.length,16+2*2*(8+16))
   assert.ok(calls.every(x=>x.method==='GET'&&(x.pathname.endsWith('/auth/me')||x.validBinding)))
   const output=JSON.stringify(report)
   for(const cookie of cookies)assert.equal(output.includes(cookie),false)
   assert.equal(output.includes('private-fixture'),false)
   assert.equal(output.includes('127.0.0.1'),false)
 })
})
for(const mode of ['bad-auth','bad-auth-user','redirect','invalid','oversize']){
 test('fails closed and stops polling on '+mode,async()=>{
   await withFixture(async(config,calls)=>{
     const report=await runSellerHttpBenchmark(config,{sleep:async()=>{}})
     assert.equal(report.passed,false)
     assert.equal(report.completed,false)
     assert.equal(calls.some(x=>x.pathname==='/unexpected'),false)
     assert.equal(calls.some(x=>x.pathname.endsWith('/conversations')),false)
     assert.equal(calls.length,mode.startsWith('bad-auth')?16:24)
   },mode)
 })
}


for(const mode of ['duplicate-list','unsafe-list','bad-field','partial-page']){
 test('HTTP acceptance rejects application-invalid live list: '+mode,async()=>{
  await withFixture(async(config,calls)=>{
    const report=await runSellerHttpBenchmark(config,{sleep:async()=>{}})
    assert.equal(report.passed,false)
    assert.equal(report.completed,false)
    assert.equal(report.scenarios.length,1)
    assert.equal(report.scenarios[0].unread.succeeded,8)
    assert.equal(report.scenarios[0].conversations.errors.invalid_response,8)
    assert.equal(calls.length,32,'Stop before another polling round')
  },mode)
 })
}
