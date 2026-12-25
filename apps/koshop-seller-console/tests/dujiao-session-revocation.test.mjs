import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

test('Dujiao reads cannot return stale session data; dispatched writes retain their outcome', {timeout:15000}, async () => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-dujiao-revoke-'))
  const sessionFile=path.join(dir,'sessions.json')
  const ids=Array.from({length:10},()=>randomUUID())
  const now=Math.floor(Date.now()/1000)
  await writeFile(sessionFile,JSON.stringify(Object.fromEntries(ids.map((id,i)=>[id,{
    username:'fixture-'+i,dujiaoToken:'fixture-token-'+i,createdAt:now,updatedAt:now,expiresAt:now+3600
  }]))))
  let arrived,release,mutations=0,authorityUnavailable=true
  const closedDenialBodies=new Set()
  const upstream=http.createServer((req,res)=>{
    const token=req.headers.authorization
    if(token==='Bearer fixture-token-9'){
      res.writeHead(authorityUnavailable?503:200,{'content-type':'application/json'})
      return res.end(JSON.stringify(authorityUnavailable?{status_code:500,msg:'internal error',data:null}:{status_code:0,data:{today_orders:17}}))
    }
    const stalledDenial=({'Bearer fixture-token-5':401,'Bearer fixture-token-7':403,'Bearer fixture-token-8':404})[token]
    if(stalledDenial){
      res.on('close',()=>{if(!res.writableEnded)closedDenialBodies.add(token)})
      res.writeHead(stalledDenial,{'content-type':'application/json'})
      res.write('{"status_code":')
      return
    }
    if(token==='Bearer fixture-token-6'){
      res.writeHead(200,{'content-type':'application/json'})
      return res.end('{"status_code":401,"data":null}')
    }
    if(token==='Bearer fixture-token-4'){
      res.writeHead(401,{'content-type':'application/json'})
      return res.end('{"status_code":401,"data":null}')
    }
    if(req.method==='PATCH')mutations++
    const payload=req.url.includes('/dashboard')?{today_orders:17}:{id:7}
    const whole=JSON.stringify({status_code:0,data:payload})
    res.writeHead(200,{'content-type':'application/json'})
    if(token==='Bearer fixture-token-3')return res.end(whole)
    res.write(whole.slice(0,10))
    release=()=>res.end(whole.slice(10))
    arrived?.()
  })
  const upstreamPort=await listen(upstream)
  let bffPort
  const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
    env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:'http://127.0.0.1:'+upstreamPort,
      LHC_API_BASE:'http://127.0.0.1:'+upstreamPort,KOSHOP_SELLER_OPERATOR_MAP:'{"fixture-0":1,"fixture-1":2}',
      SELLER_SESSION_FILE:sessionFile,QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},
    stdio:['ignore','pipe','pipe']
  })
  const closed=once(child,'close')
  let stderr='',startup
  child.stderr.setEncoding('utf8').on('data',s=>stderr+=s)
  let url
  function request(index,route,method='GET',body){
    return fetch(url+route,{method,headers:{cookie:'koshop_seller_session='+ids[index],...(body?{'content-type':'application/json'}:{})},body,signal:AbortSignal.timeout(5000)})
  }
  async function deferred(index,route,method='GET',body){
    const observed=new Promise(resolve=>{arrived=resolve})
    const response=request(index,route,method,body)
    // Prevent an unhandled rejection while waiting for the upstream checkpoint.
    response.catch(()=>{})
    await Promise.race([observed,response.then(r=>{throw Error('Unexpected early BFF response '+r.status)})])
    const logout=await request(index,'/auth/logout','POST')
    assert.equal(logout.status,200)
    release()
    return response
  }
  try{
    await Promise.race([
      new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){bffPort=Number(bound[1]);url='http://127.0.0.1:'+bffPort+'/api/koshop-seller';resolve()}})}),
      once(child,'exit').then(()=>{throw Error('Fixture BFF exited: '+stderr)}),
      new Promise((_,reject)=>{startup=setTimeout(()=>reject(Error('Fixture startup timed out')),5000)})
    ])
    clearTimeout(startup)
    const dashboard=await deferred(0,'/dashboard')
    assert.equal(dashboard.status,401,'revoked dashboard read must be rejected')
    assert.equal((await dashboard.json()).data,undefined)
    const detail=await deferred(1,'/products/7')
    assert.equal(detail.status,401,'revoked product detail must be rejected')
    assert.equal((await detail.json()).data,undefined)
    const write=await deferred(2,'/products/7/status','POST','{"status":"on_sale"}')
    assert.equal(write.status,200)
    assert.equal((await write.json()).ok,true)
    assert.equal(mutations,1)
    // The status header proves rejection even though the upstream never
    // completes its body. Session invalidation must reach the durable store
    // and must not invalidate any other synthetic seller.
    const stalled401=await request(5,'/dashboard')
    assert.equal(stalled401.status,401)
    assert.equal((await stalled401.json()).ok,false)
    assert.equal((await request(5,'/auth/me')).status,401)
    const business401=await request(6,'/dashboard')
    assert.equal(business401.status,401)
    assert.equal((await request(6,'/auth/me')).status,401)
    for(const [id,status] of [[7,403],[8,404]]){
      const denied=await request(id,'/dashboard')
      assert.equal(denied.status,status)
      assert.equal((await denied.json()).ok,false)
      assert.equal((await request(id,'/auth/me')).status,200,'Resource denial is not credential revocation')
    }
    // Actual Go auth middleware uses HTTP 503 / business 500 when the
    // authoritative database or RBAC store cannot be read. Never turn that
    // transient denial into a local logout or demand for new credentials.
    const failedAuthority=await request(9,'/dashboard')
    assert.equal(failedAuthority.status,502)
    assert.equal((await failedAuthority.json()).ok,false)
    assert.equal((await request(9,'/auth/me')).status,200)
    assert.ok(JSON.parse(await readFile(sessionFile,'utf8'))[ids[9]])
    authorityUnavailable=false
    const recoveredAuthority=await request(9,'/dashboard')
    assert.equal(recoveredAuthority.status,200)
    assert.equal((await recoveredAuthority.json()).ok,true)
    const durable=JSON.parse(await readFile(sessionFile,'utf8'))
    assert.equal(durable[ids[5]],undefined);assert.equal(durable[ids[6]],undefined)
    assert.ok(durable[ids[3]]&&durable[ids[7]]&&durable[ids[8]],'Other authorized sessions must remain durable')
    const deadline=performance.now()+2000
    while(closedDenialBodies.size<3&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10))
    assert.equal(closedDenialBodies.size,3,'Unused denial streams must be cancelled')
    const invalid=await request(4,'/dashboard')
    assert.equal(invalid.status,401)
    assert.equal((await request(4,'/auth/me')).status,401)
    assert.equal((await request(3,'/auth/me')).status,200)
    assert.equal((await request(3,'/dashboard')).status,200)
  }finally{
    clearTimeout(startup);child.kill();await closed
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))
    await rm(dir,{recursive:true,force:true})
  }
})
