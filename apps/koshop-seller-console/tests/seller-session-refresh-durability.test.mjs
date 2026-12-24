import assert from 'node:assert/strict'
import test from 'node:test'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,mkdtemp,rename,rm,writeFile,readFile} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

test('actual BFF rejects repeated refresh while session persistence is unavailable and retries after recovery',{timeout:15000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'koshop-refresh-durable-'))
 const file=path.join(dir,'sessions.json'),backup=path.join(dir,'old.json')
 const id=randomUUID(),other=randomUUID(),now=Math.floor(Date.now()/1000)
 await writeFile(file,JSON.stringify({[id]:{username:'fixture',dujiaoToken:'synthetic',expiresAt:now+120},
  [other]:{username:'other',dujiaoToken:'synthetic-other',expiresAt:now+3600}}))
 const reserve=http.createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening')
 const port=reserve.address().port;reserve.close();await once(reserve,'close')
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server/server.mjs',import.meta.url))],{
   env:{HOST:'127.0.0.1',PORT:String(port),SELLER_SESSION_FILE:file,SELLER_SESSION_TTL_SECONDS:'3600',
     QUICK_REPLIES_FILE:path.join(dir,'replies.json'),NO_PROXY:'127.0.0.1'},stdio:['ignore','pipe','pipe']})
 const closed=once(child,'close');let stderr='',timer
 child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk)
 try{
  await Promise.race([
   new Promise(resolve=>{let stdout='';child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;if(stdout.includes('Koshop seller BFF listening'))resolve()})}),
   once(child,'exit').then(()=>{throw Error('Fixture exited: '+stderr)}),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Fixture startup timeout')),5000)})
  ])
  clearTimeout(timer)
  const me=(session=id)=>fetch('http://127.0.0.1:'+port+'/api/koshop-seller/auth/me',{headers:{cookie:'koshop_seller_session='+session},signal:AbortSignal.timeout(5000)})
  await rename(file,backup);await mkdir(file)
  for(let i=0;i<2;i++){
    const failed=await me()
    assert.equal(failed.status,503,'no optimistic expiry may authenticate while the durable refresh fails')
    assert.equal((await failed.json()).ok,false)
  }
  // A distinct unaffected session whose refresh is not due remains valid.
  assert.equal((await me(other)).status,200)
  await rm(file,{recursive:true});await rename(backup,file)
  const recovered=await me();assert.equal(recovered.status,200)
  const saved=JSON.parse(await readFile(file,'utf8'))
  assert.ok(saved[id].expiresAt>=now+3600)
  assert.ok(Object.hasOwn(saved,other))
 }finally{clearTimeout(timer);child.kill();await closed;await rm(dir,{recursive:true,force:true})}
})
