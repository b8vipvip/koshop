import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const candidates=[process.env.CHROME_BIN,'google-chrome','google-chrome-stable','chromium','chromium-browser'].filter(Boolean)
const chrome=candidates.find(command=>spawnSync(command,['--version'],{encoding:'utf8',timeout:5000}).status===0)
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function eventually(check,description,{timeoutMs=10000,fatal=()=>null}={}){
 const deadline=performance.now()+timeoutMs
 let lastError
 while(performance.now()<deadline){
   // A process exit or spawn failure cannot become healthy by polling.
   const stopped=fatal()
   if(stopped)throw stopped
   try{const value=await check();if(value)return value}catch(error){lastError=error}
   await delay(50)
 }
 const stopped=fatal()
 if(stopped)throw stopped
 throw Error('Timed out: '+description+(lastError?.message?' ('+lastError.message+')':''))
}
async function connectCdp(url){
 const socket=new WebSocket(url)
 await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error('CDP socket open timeout')),5000)
   socket.addEventListener('open',()=>{clearTimeout(timeout);resolve()},{once:true})
   socket.addEventListener('error',()=>{clearTimeout(timeout);reject(Error('CDP socket failed'))},{once:true})
 })
 let next=0
 const requests=new Map()
 socket.addEventListener('message',event=>{
   let data;try{data=JSON.parse(event.data)}catch{return}
   const pending=requests.get(data.id)
   if(!pending)return
   requests.delete(data.id);clearTimeout(pending.timer)
   if(data.error)pending.reject(Error(data.error.message));else pending.resolve(data.result)
 })
 const call=(method,params={})=>new Promise((resolve,reject)=>{
   const id=++next
   const timer=setTimeout(()=>{requests.delete(id);reject(Error('CDP '+method+' timeout'))},10000)
   requests.set(id,{resolve,reject,timer})
   socket.send(JSON.stringify({id,method,params}))
 })
 return {close:()=>socket.close(),eval:async(expression)=>{
   const data=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
   if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description||data.exceptionDetails.text)
   return data.result.value
 }}
}

// Only a disposable localhost origin and empty browser profile. The hosted
// CI runner's preinstalled Chrome is required; local environments may omit
// it, but the actual multi-target regression cannot silently skip in CI.
test('actual Chromium tabs preserve affiliate withdrawal identity and exact completion',{timeout:45000,skip:!chrome&&process.env.CI!=='true'?'No executable Chromium/Chrome in this local environment':false},async()=>{
 assert.ok(chrome,'Chrome is required for the CI browser regression')
 const source=await readFile(new URL('../src/utils/affiliateWithdrawIdentity.mjs',import.meta.url))
 const server=createServer((req,res)=>{
   if(req.url==='/pending.mjs'){res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'});res.end(source)}
   else if(req.url==='/'){res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><title>Isolated KoShop affiliate withdrawal fixture</title>')}
   else{res.writeHead(404);res.end()}
 })
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const origin='http://127.0.0.1:'+server.address().port
 const profile=await mkdtemp(join(tmpdir(),'koshop-affiliate-withdraw-chrome-'))
 let child,stderr='',closed,closedSettled=false,exited=false,launchFailure=null,exitDescription=''
 const tabs=[]
 try{
   child=spawn(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']})
   child.stderr.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-3000)})
   // Observe both spawn errors and exit; an exit must bypass transient
   // readiness polling. Keep stderr bounded to this synthetic profile.
   child.once('error',error=>{launchFailure=error;exited=true})
   child.once('exit',(code,signal)=>{exited=true;exitDescription='code='+code+' signal='+signal})
   closed=new Promise(resolve=>child.once('close',()=>{closedSettled=true;resolve()}))
   const failed=()=>launchFailure
     ? Error('Chrome launch failed: '+launchFailure.message)
     : exited?Error('Chrome exited before readiness: '+exitDescription+' '+stderr):null
   const port=await eventually(async()=>{
     const file=await readFile(join(profile,'DevToolsActivePort'),'utf8')
     const value=Number(file.split('\n')[0])
     if(!Number.isInteger(value)||value<1||value>65535)return 0
     const response=await fetch('http://127.0.0.1:'+value+'/json/version',{signal:AbortSignal.timeout(500)})
     if(!response.ok)return 0
     const info=await response.json()
     return typeof info.webSocketDebuggerUrl==='string'?value:0
   },'Chrome debugging port',{timeoutMs:20000,fatal:failed})
   for(let i=0;i<2;i++){
     const response=await fetch('http://127.0.0.1:'+port+'/json/new?'+origin+'/',{method:'PUT'})
     if(!response.ok)throw Error('Could not open isolated Chrome target')
     const target=await response.json()
     const tab=await connectCdp(target.webSocketDebuggerUrl);tabs.push(tab)
     await eventually(()=>tab.eval('location.origin === '+JSON.stringify(origin)),'fixture origin')
     await tab.eval("import('/pending.mjs').then(module=>{window.pendingFixture=module;return true})")
   }
   const [a,b]=tabs
   // No real payout endpoint: native secure-context IndexedDB, WebCrypto
   // and legacy localStorage migration are exercised on the same disposable localhost origin.
   const scope='a'.repeat(64),other='b'.repeat(64)
   const payload={amount:'7.00',channel:'synthetic',account:'fixture-private'}
   const claim=(scope,value)=>`pendingFixture.claimAffiliateWithdrawIdentityAtomic(localStorage,crypto,${JSON.stringify(scope)},${JSON.stringify(value)})`
   const read=scope=>`pendingFixture.readAffiliateWithdrawPendingAtomic(localStorage,${JSON.stringify(scope)})`
   const complete=(scope,id)=>`pendingFixture.completeAffiliateWithdrawIdentityAtomic(localStorage,${JSON.stringify(scope)},${JSON.stringify(id)})`
   const firsts=await Promise.all(Array.from({length:16},(_,i)=>(i%2?a:b).eval(claim(scope,{...payload,amount:i%2?'7':'7.00'}))))
   assert.equal(new Set(firsts.map(row=>row.requestId)).size,1)
   assert.equal(await b.eval(`Object.keys(localStorage).filter(key=>key.startsWith('koshop_affiliate_withdraw_pending:')).length`),0)
   const first=firsts[0]
   assert.deepEqual(await b.eval(read(scope)),first)
   assert.equal(JSON.stringify(await b.eval(read(scope))).includes('fixture-private'),false)
   const mismatch=await b.eval(`(async()=>{try{await ${claim(scope,{...payload,amount:'8'})};return 'allocated'}catch(error){return error.code}})()`)
   assert.equal(mismatch,'WITHDRAW_PENDING_MISMATCH')
   const separate=await b.eval(claim(other,payload))
   assert.notEqual(separate.requestId,first.requestId)
   assert.equal(await a.eval(complete(scope,separate.requestId)),false)
   assert.deepEqual(await a.eval(read(scope)),first)
   assert.equal(await b.eval(complete(scope,first.requestId)),true)
   const next=await b.eval(claim(scope,payload))
   assert.notEqual(next.requestId,first.requestId)
   assert.equal(await a.eval(complete(scope,first.requestId)),false,'late receipt cannot erase new request')
   assert.deepEqual(await a.eval(read(scope)),next)
   assert.deepEqual(await a.eval(read(other)),separate)
   // Repeat the originally intermittent native cross-renderer transition
   // in both directions rather than trusting one favorable cache timing.
   let current=next
   for(let index=0;index<24;index++){
     const [older,writer]=index%2?[a,b]:[b,a]
     assert.equal(await older.eval(complete(scope,current.requestId)),true)
     const replacement=await writer.eval(claim(scope,payload))
     assert.notEqual(replacement.requestId,current.requestId)
     const [late,observed]=await Promise.all([older.eval(complete(scope,current.requestId)),writer.eval(read(scope))])
     assert.equal(late,false,'late receipt cannot retire a replacement in native cycle '+index)
     assert.deepEqual(observed,replacement)
     assert.deepEqual(await older.eval(read(scope)),replacement)
     current=replacement
   }
   assert.deepEqual(await b.eval(read(other)),separate)
   // A different tab relaunch retains the same durable pending record.
   await a.eval("window.withdrawReloadMarker=true; location.reload(); true").catch(()=>{})
   await eventually(()=>a.eval('location.origin === '+JSON.stringify(origin)+' && !window.withdrawReloadMarker && document.readyState === "complete"'),'reloaded fixture document')
   await a.eval("import('/pending.mjs').then(module=>{window.pendingFixture=module;return true})")
   assert.deepEqual(await a.eval(claim(scope,payload)),current)
   // Native transaction is held over the same store by another document.
   // Revoking the captured action before release must never allocate.
   const revoked='c'.repeat(64)
   await a.eval(`(async()=>{const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('koshop_affiliate_withdraw_pending_v2',1);request.onsuccess=()=>resolve(request.result);request.onerror=reject})
     const tx=db.transaction('state','readwrite');const store=tx.objectStore('state');window.releaseFixtureLock=()=>{window.fixtureReleased=true};window.fixtureReleased=false
     tx.oncomplete=()=>db.close();const spin=()=>{const request=store.get('held');request.onsuccess=()=>{if(!window.fixtureReleased)spin()}};spin();return true})()`)
   await b.eval(`window.fixtureActionCurrent=true;window.fixtureTxnQueued=false;window.fixtureOriginalTransaction=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(...args){window.fixtureTxnQueued=true;return window.fixtureOriginalTransaction.apply(this,args)};window.queuedClaim=pendingFixture.claimAffiliateWithdrawIdentityAtomic(localStorage,crypto,${JSON.stringify(revoked)},${JSON.stringify(payload)},{isCurrent:()=>window.fixtureActionCurrent}).then(()=> 'allocated',error=>error.name);true`)
   await eventually(()=>b.eval('window.fixtureTxnQueued===true'),'native withdrawal transaction queued')
   await b.eval("window.fixtureActionCurrent=false;true")
   await a.eval("window.releaseFixtureLock();true")
   assert.equal(await b.eval('window.queuedClaim'),'AbortError')
   await b.eval('IDBDatabase.prototype.transaction=window.fixtureOriginalTransaction;true')
   assert.equal(await a.eval(read(revoked)),null,'revoked native claim must not allocate')

   // If the authenticated account changes while WebCrypto is still
   // resolving, the stale action must stop before opening an IDB transaction.
   const switchedScope='e'.repeat(64)
   await b.eval(`window.accountDigestStarted=false;window.releaseAccountDigest=null
     window.delayedAccountCrypto={
       subtle:{digest:async(algorithm,bytes)=>{
         window.accountDigestStarted=true
         await new Promise(resolve=>window.releaseAccountDigest=resolve)
         return crypto.subtle.digest(algorithm,bytes)
       }},
       randomUUID:()=>crypto.randomUUID()
     };window.accountActionCurrent=true
     window.accountSwitchClaim=pendingFixture.claimAffiliateWithdrawIdentityAtomic(localStorage,window.delayedAccountCrypto,${JSON.stringify(switchedScope)},${JSON.stringify(payload)},{isCurrent:()=>window.accountActionCurrent}).then(()=> 'allocated',error=>error.name);true`)
   await eventually(()=>b.eval('window.accountDigestStarted===true'),'withdrawal digest pending during account switch')
   await b.eval('window.accountActionCurrent=false;window.releaseAccountDigest();true')
   assert.equal(await b.eval('window.accountSwitchClaim'),'AbortError','account switch during fingerprint must cancel the stale action')
   assert.equal(await a.eval(read(switchedScope)),null,'account switch must not reserve an identity for the previous account')

   // Native storage failures must never fall back to a cached renderer
   // snapshot or allocate a second financial identity.
   const failureScope='d'.repeat(64)
   const failedOpen=await b.eval(`(async()=>{try{
     await pendingFixture.claimAffiliateWithdrawIdentityAtomic(localStorage,crypto,${JSON.stringify(failureScope)},${JSON.stringify(payload)},{indexedDB:{open(){throw Error('synthetic IDB open failure')}}})
     return 'allocated'
   }catch(error){return error.code}})()`)
   assert.equal(failedOpen,'WITHDRAW_IDENTITY_UNAVAILABLE','native IDB open failure must fail closed')
   assert.equal(await a.eval(read(failureScope)),null,'failed open must not allocate an identity')

   // Abort a real native read/write transaction after it is created. The
   // failure must be surfaced, and the next healthy transaction must see
   // no partially committed request.
   await b.eval(`window.originalWithdrawTransaction=IDBDatabase.prototype.transaction
     window.abortNextWithdrawTransaction=true
     IDBDatabase.prototype.transaction=function(...args){
       const tx=window.originalWithdrawTransaction.apply(this,args)
       if(window.abortNextWithdrawTransaction&&args[1]==='readwrite'){
         window.abortNextWithdrawTransaction=false
         queueMicrotask(()=>{try{tx.abort()}catch{}})
       }
       return tx
     };true`)
   const aborted=await b.eval(`(async()=>{try{
     await pendingFixture.claimAffiliateWithdrawIdentityAtomic(localStorage,crypto,${JSON.stringify(failureScope)},${JSON.stringify(payload)})
     return 'allocated'
   }catch(error){return error.code}})()`)
   assert.equal(aborted,'WITHDRAW_IDENTITY_UNAVAILABLE','aborted native transaction must fail closed')
   await b.eval('IDBDatabase.prototype.transaction=window.originalWithdrawTransaction;true')
   assert.equal(await a.eval(read(failureScope)),null,'aborted transaction must not leave a pending identity')
   const recovered=await a.eval(claim(failureScope,payload))
   assert.match(recovered.requestId,/^[0-9a-f-]{36}$/,'a later healthy transaction may recover explicitly')
   assert.deepEqual(await b.eval(read(failureScope)),recovered)

 }finally{
   for(const tab of tabs)tab.close()
   if(child&&!exited){child.kill('SIGTERM');await Promise.race([closed,delay(1500)]);if(!exited){child.kill('SIGKILL');await Promise.race([closed,delay(1500)])}}
   if(closed&&!closedSettled){await Promise.race([closed,delay(1500)]);if(!closedSettled)child.stderr?.destroy()}
   server.closeAllConnections();await new Promise(resolve=>server.close(resolve))
   await rm(profile,{recursive:true,force:true,maxRetries:3})
 }
})
