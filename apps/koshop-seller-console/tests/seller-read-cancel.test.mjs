import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done});return {promise,resolve}}
const wait=(promise,ms,message)=>new Promise((resolve,reject)=>{
  const id=setTimeout(()=>reject(Error(message)),ms)
  promise.then(value=>{clearTimeout(id);resolve(value)},error=>{clearTimeout(id);reject(error)})
})
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port}

test('actual BFF cancels abandoned upstream GET while a dispatched mutation retains its lifecycle',{timeout:15000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-cancel-reads-'))
 const sessionId=randomUUID(),sessionFile=path.join(dir,'sessions.json')
 await writeFile(sessionFile,JSON.stringify({[sessionId]:{username:'fixture',lhcOperatorId:1,dujiaoToken:'synthetic',expiresAt:Math.floor(Date.now()/1000)+604800}}))
 const reads=Array.from({length:4},()=>({started:deferred(),closed:deferred()})),writeStarted=deferred(),releaseWrite=deferred(),writeFinished=deferred()
 let writePrematurelyClosed=false,unreadCalls=0
 const upstream=http.createServer(async(req,res)=>{
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:'fixture'}}))}

    if(req.method==='GET'&&req.url.startsWith('/api/v1/admin/products')){
      const fixture=reads[req.url.includes('fixture-body')?1:0]
      res.on('close',()=>fixture.closed.resolve(!res.writableEnded))
      if(req.url.includes('fixture-body')){res.writeHead(200,{'content-type':'application/json'});res.write('{"status_code":0')}
      fixture.started.resolve();return
    }
    if(req.method==='GET'&&req.url.includes('/(action)/conversation/(id)/7')){
      const fixture=reads[2];res.on('close',()=>fixture.closed.resolve(!res.writableEnded));fixture.started.resolve();return
    }
    if(req.method==='GET'&&req.url.includes('/(action)/messages/(id)/7')){
      const fixture=reads[3];res.on('close',()=>fixture.closed.resolve(!res.writableEnded));fixture.started.resolve();return
    }
    if(req.url.includes('/(action)/unread')){unreadCalls++;res.writeHead(200);res.end('{"ok":true}');return}
    if(req.method==='PATCH'&&req.url==='/api/v1/admin/products/42'){
      req.resume()
      res.on('close',()=>{if(!res.writableEnded)writePrematurelyClosed=true})
      writeStarted.resolve()
      await releaseWrite.promise
      res.writeHead(200,{'content-type':'application/json'})
      res.end('{"status_code":0,"data":{}}',()=>writeFinished.resolve())
      return
    }
    res.writeHead(404);res.end()
 })
 const upstreamPort=await listen(upstream)
 let port
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
    env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,LHC_API_BASE:'http://127.0.0.1:'+upstreamPort,KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":1}',
      SELLER_SESSION_FILE:sessionFile,QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close')
 let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
 let prefix;const cookie='koshop_seller_session='+sessionId
 try{
    await Promise.race([
      new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);prefix='http://127.0.0.1:'+port+'/api/koshop-seller';resolve()}})}),
      once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
    ])
    clearTimeout(timer)
    for(const [index,target] of ['/products','/products?keyword=fixture-body','/messages/conversations/7/context','/messages/conversations/7/messages'].entries()){
      const getController=new AbortController()
      const read=fetch(prefix+target,{headers:{cookie},signal:getController.signal}).catch(e=>e)
      await wait(reads[index].started.promise,2000,'GET must reach synthetic upstream')
      if(index===1)await new Promise(resolve=>setTimeout(resolve,40))
      getController.abort()
      assert.equal((await read).name,'AbortError')
      assert.equal(await wait(reads[index].closed.promise,3000,'Abandoned GET must close upstream promptly'),true)
    }
    assert.equal((await fetch(prefix+'/health')).status,200)
    const wrongMethod=await fetch(prefix+'/messages/unread-count',{method:'POST',headers:{cookie}})
    assert.equal(wrongMethod.status,405);assert.equal(unreadCalls,0)
    const writeController=new AbortController()
    const write=fetch(prefix+'/products/42/status',{method:'POST',headers:{cookie,'content-type':'application/json'},body:'{"status":"on_sale"}',signal:writeController.signal}).catch(e=>e)
    await wait(writeStarted.promise,2000,'Mutation must be dispatched')
    writeController.abort()
    assert.equal((await write).name,'AbortError')
    await new Promise(resolve=>setTimeout(resolve,150))
    assert.equal(writePrematurelyClosed,false,'Dispatched mutation must not be cancelled by browser disconnect')
    releaseWrite.resolve()
    await wait(writeFinished.promise,2000,'Synthetic mutation must finish')
    assert.equal(writePrematurelyClosed,false)
    assert.equal((await fetch(prefix+'/health')).status,200)
 }finally{
    clearTimeout(timer);releaseWrite.resolve();child.kill();await closed;upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));await rm(dir,{recursive:true,force:true})
 }
})
