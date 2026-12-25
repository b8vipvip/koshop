import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

async function listen(server){
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return server.address().port
}
test('seller view binding rejects a stale tab with a different cookie before dispatch or logout', {timeout:15000}, async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-view-binding-'))
  const sessionFile=path.join(dir,'sessions.json')
  const a=randomUUID(),b=randomUUID(),now=Math.floor(Date.now()/1000)
  await writeFile(sessionFile,JSON.stringify(Object.fromEntries([a,b].map((id,i)=>[id,{
    username:'same-fixture-seller',dujiaoToken:'fixture-'+i,createdAt:now,updatedAt:now,expiresAt:now+3600
  }]))))
  let upstreamRequests=0
  const upstream=http.createServer((req,res)=>{
    upstreamRequests++
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({status_code:0,data:{today_orders:1,id:7}}))
  })
  const upstreamPort=await listen(upstream)
  let port
  
  const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
    env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,SELLER_SESSION_FILE:sessionFile,
      QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},
    stdio:['ignore','pipe','pipe']
  })
  const closed=once(child,'close')
  let stderr='',timer
  child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
  const request=(cookie,route,binding,method='GET',body,extraHeaders={})=>fetch('http://127.0.0.1:'+port+'/api/koshop-seller'+route,{
    method,headers:{cookie:'koshop_seller_session='+cookie,...(binding!==undefined?{'x-koshop-seller-session-binding':binding}:{}),...(body?{'content-type':'application/json'}:{}),...extraHeaders},
    body,signal:AbortSignal.timeout(5000)
  })
  try{
    await Promise.race([
      new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){port=Number(bound[1]);resolve()}})}),
      once(child,'exit').then(()=>{throw Error('Fixture BFF exited: '+stderr)}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture BFF startup timeout')),5000)})
    ])
    clearTimeout(timer)
    const first=await (await request(a,'/auth/me')).json(),second=await (await request(b,'/auth/me')).json()
    assert.equal(first.user.username,second.user.username)
    assert.match(first.sessionBinding,/^[a-f0-9]{64}$/)
    assert.match(second.sessionBinding,/^[a-f0-9]{64}$/)
    assert.notEqual(first.sessionBinding,second.sessionBinding)
    assert.notEqual(first.sessionBinding,a)
    assert.notEqual(first.sessionBinding,'fixture-0')
    // Cookie and view binding are valid, but another same-site origin must
    // not be able to dispatch a mutation or log the current seller out.
    for(const route of ['/auth/logout','/products/7/status','/auth/login']){
      const body=route.endsWith('/status')?'{"status":"on_sale"}':route.endsWith('/login')?'{"username":"fixture","password":"synthetic"}':undefined
      const forged=await request(b,route,second.sessionBinding,'POST',body,{origin:'https://sibling.fixture.invalid','sec-fetch-site':'same-site'})
      assert.equal(forged.status,403,route)
      assert.equal(forged.headers.has('set-cookie'),false)
    }
    const nullOrigin=await request(b,'/auth/logout',second.sessionBinding,'POST',undefined,{origin:'null'})
    assert.equal(nullOrigin.status,403)
    assert.equal(upstreamRequests,0)
    assert.equal((await request(b,'/auth/me')).status,200)
    for(const [route,method,body] of [['/dashboard','GET'],['/products/7/status','POST','{"status":"on_sale"}'],['/auth/logout','POST']]){
      const invalid=await request(b,route,first.sessionBinding,method,body)
      assert.equal(invalid.status,409,route)
      assert.equal(invalid.headers.get('x-koshop-seller-session-changed'),'1')
      assert.equal(invalid.headers.has('set-cookie'),false)
      assert.equal((await invalid.json()).ok,false)
    }
    assert.equal(upstreamRequests,0,'old view must not dispatch under new cookie')
    assert.equal((await request(b,'/auth/me')).status,200,'stale logout must not revoke current cookie session')
    assert.equal((await request(b,'/dashboard','')).status,409)
    assert.equal(upstreamRequests,0)
    assert.equal((await request(b,'/dashboard',second.sessionBinding)).status,200)
    assert.equal(upstreamRequests,1)
    assert.equal((await request(b,'/dashboard')).status,200,'legacy client compatibility')
    assert.equal(upstreamRequests,2)
    const logout=await request(a,'/auth/logout',first.sessionBinding,'POST')
    assert.equal(logout.status,200)
    assert.equal(logout.headers.has('set-cookie'),false,'late bound logout cannot erase a newer browser cookie')
    assert.equal((await request(a,'/auth/me')).status,401)
    assert.equal((await request(b,'/auth/me')).status,200)
    const sameOrigin=await request(b,'/products/7/status',second.sessionBinding,'POST','{"status":"on_sale"}',{origin:'http://127.0.0.1:'+port,'sec-fetch-site':'same-origin'})
    assert.equal(sameOrigin.status,200)
    assert.equal(upstreamRequests,3)
    const legacy=await request(b,'/auth/logout',undefined,'POST')
    assert.equal(legacy.status,200)
    assert.match(legacy.headers.get('set-cookie'),/Max-Age=0/)
  }finally{
    clearTimeout(timer);child.kill();await closed
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))
    await rm(dir,{recursive:true,force:true})
  }
})
