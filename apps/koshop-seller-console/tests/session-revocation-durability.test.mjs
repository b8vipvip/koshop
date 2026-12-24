import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rename, rm, writeFile, readFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

async function freePort(){
  const reserve=http.createServer()
  reserve.listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const port=reserve.address().port
  reserve.close();await once(reserve,'close')
  return port
}
async function startBff(sessionFile){
  const port=await freePort()
  const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
    env:{HOST:'127.0.0.1',PORT:String(port),SELLER_SESSION_FILE:sessionFile,
      QUICK_REPLIES_FILE:path.join(path.dirname(sessionFile),'replies.json'),NO_PROXY:'127.0.0.1'},
    stdio:['ignore','pipe','pipe']
  })
  const closed=once(child,'close')
  let stderr='',timer
  child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk)
  try{
    await Promise.race([
      new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;if(stdout.includes('Koshop seller BFF listening'))resolve()})}),
      once(child,'exit').then(()=>{throw Error('Fixture BFF exited: '+stderr)}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture BFF startup timed out')),5000)})
    ])
  }catch(e){child.kill();await closed;throw e}
  finally{clearTimeout(timer)}
  return {
    request:(id,action,method='GET')=>fetch('http://127.0.0.1:'+port+'/api/koshop-seller/auth/'+action,{
      method,headers:{cookie:'koshop_seller_session='+id},signal:AbortSignal.timeout(5000)}),
    stop:async()=>{child.kill();await closed}
  }
}

test('failed durable logout is retried rather than falsely acknowledging a restartable session', {timeout:18000}, async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-revoke-durability-'))
  const sessionFile=path.join(dir,'sessions.json'),backup=path.join(dir,'old-sessions.json')
  const revoked=randomUUID(),unrelated=randomUUID(),now=Math.floor(Date.now()/1000)
  await writeFile(sessionFile,JSON.stringify(Object.fromEntries([revoked,unrelated].map((id,i)=>[id,{
    username:'fixture-'+i,dujiaoToken:'fixture-'+i,createdAt:now,updatedAt:now,expiresAt:now+3600
  }]))))
  let bff
  try{
    bff=await startBff(sessionFile)
    // Preserve exact pre-logout file, then make atomic rename fail in the
    // private synthetic fixture. The process has already loaded sessions.
    await rename(sessionFile,backup)
    await mkdir(sessionFile)
    const failed=await bff.request(revoked,'logout','POST')
    assert.equal(failed.ok,false)
    assert.equal((await failed.json()).ok,false)
    assert.equal(failed.headers.has('set-cookie'),false)
    const denied=await bff.request(revoked,'me')
    assert.equal(denied.status,401,'fail closed in memory even while disk is unavailable')
    // Repeating while disk is still unavailable cannot be reported as success.
    const again=await bff.request(revoked,'logout','POST')
    assert.equal(again.ok,false,'retry must not acknowledge unpersisted revocation')
    assert.equal((await again.json()).ok,false)
    await rm(sessionFile,{recursive:true})
    await rename(backup,sessionFile)
    const retry=await bff.request(revoked,'logout','POST')
    assert.equal(retry.status,200)
    assert.equal((await retry.json()).ok,true)
    const stored=JSON.parse(await readFile(sessionFile,'utf8'))
    assert.equal(Object.hasOwn(stored,revoked),false,'success must durably remove original session')
    assert.equal(Object.hasOwn(stored,unrelated),true)
    await bff.stop();bff=undefined
    bff=await startBff(sessionFile)
    assert.equal((await bff.request(revoked,'me')).status,401,'revoked session cannot resurrect after process restart')
    assert.equal((await bff.request(unrelated,'me')).status,200)
  }finally{
    if(bff)await bff.stop()
    await rm(dir,{recursive:true,force:true})
  }
})
