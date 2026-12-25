import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdir, mkdtemp, rename, rm, readFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

async function listen(server){
  server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port
}

test('failed session persistence never issues a cookie or retains an unreachable authenticated record', {timeout:15000}, async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-login-durability-'))
  const sessionFile=path.join(dir,'state','sessions.json'),backup=path.join(dir,'state','old-sessions.json')
  const upstream=http.createServer((req,res)=>{
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({status_code:0,data:{token:'synthetic-fixture-token'}}))
  })
  const upstreamPort=await listen(upstream)
  let port
  const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
    env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,
      SELLER_SESSION_FILE:sessionFile,SELLER_LOGIN_RATE_LIMIT_FILE:path.join(dir,'rate','attempts.json'),
      QUICK_REPLIES_FILE:path.join(dir,'replies','replies.json'),NO_PROXY:'127.0.0.1'},
    stdio:['ignore','pipe','pipe']
  })
  const closed=once(child,'close');let stderr='',timer
  child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
  try{
    await Promise.race([
      new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);resolve()}})}),
      once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
    ])
    clearTimeout(timer)
    const endpoint='http://127.0.0.1:'+port+'/api/koshop-seller/auth/'
    const login=()=>fetch(endpoint+'login',{method:'POST',headers:{'content-type':'application/json'},
      body:'{"username":"fixture","password":"synthetic"}',signal:AbortSignal.timeout(5000)})
    // Inject a session-only rename failure while the test login-rate store stays writable.
    await rename(sessionFile,backup);await mkdir(sessionFile)
    for(let i=0;i<2;i++){
      const failed=await login()
      assert.equal(failed.status,503)
      assert.equal((await failed.json()).ok,false)
      assert.equal(failed.headers.has('set-cookie'),false)
    }
    await rm(sessionFile,{recursive:true});await rename(backup,sessionFile)
    const recovered=await login()
    assert.equal(recovered.status,200)
    const cookie=recovered.headers.get('set-cookie').split(';')[0]
    const stored=JSON.parse(await readFile(sessionFile,'utf8'))
    assert.equal(Object.keys(stored).length,1,'only the login for which a cookie was issued may remain')
    assert.equal(Object.hasOwn(stored,cookie.split('=')[1]),true)
    const me=await fetch(endpoint+'me',{headers:{cookie},signal:AbortSignal.timeout(5000)})
    assert.equal(me.status,200)
  }finally{
    clearTimeout(timer);child.kill();await closed
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))
    await rm(dir,{recursive:true,force:true})
  }
})
