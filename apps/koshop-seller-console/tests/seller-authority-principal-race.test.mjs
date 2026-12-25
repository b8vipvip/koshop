import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {randomUUID,createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'

const bff=fileURLToPath(new URL('../server/server.mjs',import.meta.url))
const binding=id=>createHash('sha256').update('koshop-seller-view-v1:').update(id).digest('hex')
const respond=(res,status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body))}

async function fixture(run,{change=false,unavailable=false}={}){
  const dir=await mkdtemp(join(tmpdir(),'seller-principal-race-'))
  const ids=[randomUUID(),randomUUID()],tokens=[randomUUID(),randomUUID()],lhcToken=randomUUID()
  const now=Math.floor(Date.now()/1000)
  const file=join(dir,'sessions.json')
  await writeFile(file,JSON.stringify(Object.fromEntries(ids.map((id,i)=>[id,{username:'seller-'+i,dujiaoToken:tokens[i],lhcOperatorId:i+1,createdAt:now,updatedAt:now,expiresAt:now+604800}]))),{mode:0o600})
  const calls=[0,0]
  let changed=false,child,closed
  const upstream=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1')
    if(url.pathname==='/api/v1/admin/session-authority'){
      const i=tokens.findIndex(t=>req.headers.authorization==='Bearer '+t)
      if(i<0)return respond(res,401,{status_code:401})
      calls[i]++
      if(i===0&&unavailable&&calls[i]===2)return respond(res,503,{status_code:503})
      // Preserve the username and token, but replace the immutable ID after
      // the downstream read. A same-name replacement is not the same principal.
      return respond(res,200,{status_code:0,data:{username:'seller-'+i,admin_id:i===0&&changed?'101':String(i+1)}})
    }
    if(url.pathname==='/index.php/site_admin/koshopchat/api/(action)/unread'){
      if(req.headers.authorization!=='Bearer '+lhcToken)return respond(res,403,{ok:false})
      const operator=req.headers['x-koshop-operator-id']
      if(operator==='1'){if(change)changed=true;return respond(res,200,{ok:true,count:17})}
      if(operator==='2')return respond(res,200,{ok:true,count:23})
    }
    return respond(res,404,{ok:false})
  })
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
  try{
    const origin='http://127.0.0.1:'+upstream.address().port
    child=spawn(process.execPath,[bff],{env:{HOST:'127.0.0.1',PORT:'0',DUJIAO_API_BASE:origin,LHC_API_BASE:origin,LHC_API_TOKEN:lhcToken,
      SELLER_SESSION_FILE:file,KOSHOP_SELLER_OPERATOR_MAP:JSON.stringify({'seller-0':1,'seller-1':2})},stdio:['ignore','pipe','pipe']})
    closed=new Promise(resolve=>child.once('close',resolve))
    child.stderr.resume()
    const port=await new Promise((resolve,reject)=>{
      let out=''
      const timer=setTimeout(()=>reject(Error('BFF startup timeout')),5000)
      child.once('error',reject)
      child.once('close',()=>reject(Error('BFF exited')))
      child.stdout.on('data',chunk=>{
        out+=chunk
        const match=out.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)
        if(match){clearTimeout(timer);resolve(Number(match[1]))}
      })
    })
    const request=(i,path)=>fetch('http://127.0.0.1:'+port+'/api/koshop-seller/'+path,{
      headers:{cookie:'koshop_seller_session='+ids[i],'x-koshop-seller-session-binding':binding(ids[i])},signal:AbortSignal.timeout(5000)})
    await run({request,calls})
  } finally {
    if(child){child.kill();await closed}
    upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve))
    await rm(dir,{recursive:true,force:true})
  }
}
test('consistent principal can complete an authorized unread response',async()=>{
  await fixture(async({request,calls})=>{
    const response=await request(0,'messages/unread-count')
    assert.equal(response.status,200)
    assert.deepEqual(await response.json(),{ok:true,count:17})
    assert.equal(calls[0],2)
  })
})
test('same-username immutable principal replacement cannot release prior unread response or revoke another session',async()=>{
  await fixture(async({request,calls})=>{
    const response=await request(0,'messages/unread-count')
    assert.equal(response.status,401)
    assert.equal((await response.json()).count,undefined)
    assert.equal(calls[0],2)
    const stale=await request(0,'auth/me')
    assert.equal(stale.status,401)
    const other=await request(1,'messages/unread-count')
    assert.equal(other.status,200)
    assert.deepEqual(await other.json(),{ok:true,count:23})
    assert.equal(calls[1],2)
  },{change:true})
})

test('temporary authority failure after read withholds result but does not revoke the session',async()=>{
  await fixture(async({request})=>{
    const response=await request(0,'messages/unread-count')
    assert.equal(response.status,502)
    assert.equal((await response.json()).count,undefined)
    assert.equal((await request(0,'auth/me')).status,200)
    const retry=await request(0,'messages/unread-count')
    assert.equal(retry.status,200)
    assert.deepEqual(await retry.json(),{ok:true,count:17})
  },{unavailable:true})
})
