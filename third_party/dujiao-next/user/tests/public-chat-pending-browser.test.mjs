import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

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
test('browser readiness distinguishes a fatal process exit from a transient port lookup',async()=>{
 const fatalError=Error('Chrome exited: synthetic launch failure')
 await assert.rejects(eventually(async()=>false,'Chrome debugging port',{timeoutMs:100,fatal:()=>fatalError}),
  error=>error===fatalError)
 let attempts=0
 assert.equal(await eventually(async()=>{if(++attempts===1)throw Error('temporary missing port');return 9222},'test fixture',{timeoutMs:1000}),9222)
})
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
test('actual Chromium tabs coordinate buyer pending allocation and clearing',{timeout:45000,skip:!chrome&&process.env.CI!=='true'?'No executable Chromium/Chrome in this local environment':false},async()=>{
 assert.ok(chrome,'Chrome is required for the CI browser regression')
 const source=await readFile(new URL('../src/utils/publicChatIdempotency.mjs',import.meta.url))
 const fileHashSource=await readFile(new URL('../src/utils/publicChatFileHash.mjs',import.meta.url))
 const server=createServer((req,res)=>{
   if(req.url==='/pending.mjs'){res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'});res.end(source)}
   else if(req.url==='/file-hash.mjs'){res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'});res.end(fileHashSource)}
   else if(req.url==='/'){res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><title>Isolated KoShop pending-token fixture</title>')}
   else{res.writeHead(404);res.end()}
 })
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const origin='http://127.0.0.1:'+server.address().port
 const profile=await mkdtemp(join(tmpdir(),'koshop-pending-chrome-'))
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
   // Exercise the genuine native FileReader and WebCrypto in the same
   // isolated secure localhost context, not only the synthetic reader.
   const fileHash=await a.eval("(async()=>{const {sha256PublicChatFile}=await import('/file-hash.mjs');const file=new File([new Uint8Array([0,255,42,9])],'fixture.png');const c=new AbortController();const pending=sha256PublicChatFile(file,c.signal);c.abort();let aborted;try{await pending;aborted='completed'}catch(e){aborted=e.name}return {aborted,hash:await sha256PublicChatFile(file)}})()")
   assert.deepEqual(fileHash,{aborted:'AbortError',hash:createHash('sha256').update(Buffer.from([0,255,42,9])).digest('hex')})
   for(const [mode,base] of [['concurrent',100],['second-batch',200]]){
     const opts='{indexedDB}'
     for(let i=0;i<15;i++){
       const chat=base+i
       const allocate=token=>`pendingFixture.getPendingPublicChatRequestAtomic(localStorage,${chat},'text',{content:'same fixture'},()=>${JSON.stringify(token)},${opts})`
       const [first,second]=await Promise.all([a.eval(allocate('request-tab-a-'+chat+'-fixture')),b.eval(allocate('request-tab-b-'+chat+'-fixture'))])
       assert.deepEqual(first,second,mode+' must allocate one token for concurrent tabs')
       const list=()=>`pendingFixture.listPendingPublicChatRequestsAtomic(localStorage,${chat},${opts})`
       assert.equal((await a.eval(list())).length,1)
       const clear=pending=>`pendingFixture.clearPendingPublicChatRequestAtomic(localStorage,${chat},${JSON.stringify(pending)},${opts})`
       await b.eval(clear(first))
       const next=await a.eval(allocate('request-intentional-'+chat+'-fixture'))
       assert.notEqual(next.requestId,first.requestId)
       await b.eval(clear(first))
       const records=await b.eval(list())
       assert.equal(records.length,1)
       assert.equal(records[0].requestId,next.requestId,'Late acknowledgement cannot delete a newer token')
     }
   }
   // Legacy localStorage is imported once. After authoritative clearing,
   // a stale legacy renderer shadow must not resurrect the old token.
   const legacy=await a.eval("pendingFixture.getPendingPublicChatRequest(localStorage,998,'text',{content:'legacy fixture'},()=>'legacy-browser-token-998')")
   const imported=await a.eval("pendingFixture.getPendingPublicChatRequestAtomic(localStorage,998,'text',{content:'legacy fixture'},()=>'must-not-replace-legacy',{indexedDB})")
   assert.deepEqual(imported,legacy)
   await b.eval(`pendingFixture.clearPendingPublicChatRequestAtomic(localStorage,998,${JSON.stringify(imported)},{indexedDB})`)
   const next=await b.eval("pendingFixture.getPendingPublicChatRequestAtomic(localStorage,998,'text',{content:'legacy fixture'},()=>'intentional-browser-token-998',{indexedDB})")
   assert.notEqual(next.requestId,legacy.requestId)
   assert.equal((await a.eval("pendingFixture.listPendingPublicChatRequestsAtomic(localStorage,998,{indexedDB})"))[0].requestId,next.requestId)
   // Actual shared IndexedDB: an elapsed retention window never erases
   // an unresolved attempt or permits either tab to allocate a replacement.
   const expiryChat=997
   const expiryPayload="{content:'old uncertain fixture'}"
   const old=await a.eval(`pendingFixture.getPendingPublicChatRequestAtomic(localStorage,${expiryChat},'text',${expiryPayload},()=>'old-expiry-fixture',{indexedDB,now:()=>1000})`)
   const tryExpired=token=>`(async()=>{try{await pendingFixture.getPendingPublicChatRequestAtomic(localStorage,${expiryChat},'text',${expiryPayload},()=>${JSON.stringify(token)},{indexedDB,now:()=>2678401000});return 'allocated'}catch(e){return {code:e.code,pending:e.pending}}})()`
   const [expiredA,expiredB]=await Promise.all([a.eval(tryExpired('must-not-reissue-a')),b.eval(tryExpired('must-not-reissue-b'))])
   assert.deepEqual(expiredA,{code:'IDEMPOTENCY_STORAGE_UNAVAILABLE',pending:old})
   assert.deepEqual(expiredB,expiredA)
   const oldRecords=await b.eval(`pendingFixture.listPendingPublicChatRequestsAtomic(localStorage,${expiryChat},{indexedDB,now:()=>2678401000})`)
   assert.equal(oldRecords.length,1);assert.equal(oldRecords[0].requestId,old.requestId)
   await b.eval(`pendingFixture.clearPendingPublicChatRequestAtomic(localStorage,${expiryChat},${JSON.stringify(old)},{indexedDB})`)
   const intentional=await a.eval(`pendingFixture.getPendingPublicChatRequestAtomic(localStorage,${expiryChat},'text',${expiryPayload},()=>'new-confirmed-intent',{indexedDB,now:()=>2678401000})`)
   assert.notEqual(intentional.requestId,old.requestId)
   // Keep a genuine readwrite transaction active in tab A while B waits.
   // Continuous get requests retain the store's exclusive transaction lock.
   await a.eval("(async()=>{const db=await new Promise((resolve,reject)=>{const open=indexedDB.open('koshop_public_chat_pending_v1',1);open.onsuccess=()=>resolve(open.result);open.onerror=reject});window.releaseFixture=false;return new Promise(start=>{const tx=db.transaction('state','readwrite'),store=tx.objectStore('state');tx.oncomplete=()=>db.close();let first=true;function pump(){const req=store.get('999');req.onsuccess=()=>{if(first){first=false;start(true)}if(!window.releaseFixture)pump()}}pump()})})()")
   const cancelled=await b.eval("(async()=>{const controller=new AbortController();setTimeout(()=>controller.abort(),50);try{await pendingFixture.getPendingPublicChatRequestAtomic(localStorage,999,'text',{content:'stale'},()=>'must-not-allocate-fixture',{indexedDB,signal:controller.signal});return 'allocated'}catch(error){return error.name}})()")
   assert.equal(cancelled,'AbortError')
   await a.eval('window.releaseFixture=true;true')
   assert.equal((await b.eval("pendingFixture.listPendingPublicChatRequestsAtomic(localStorage,999,{indexedDB})")).length,0)
 }finally{
   for(const tab of tabs)tab.close()
   if(child&&!exited){child.kill('SIGTERM');await Promise.race([closed,delay(1500)]);if(!exited){child.kill('SIGKILL');await Promise.race([closed,delay(1500)])}}
   if(closed&&!closedSettled){await Promise.race([closed,delay(1500)]);if(!closedSettled)child.stderr?.destroy()}
   server.closeAllConnections();await new Promise(resolve=>server.close(resolve))
   await rm(profile,{recursive:true,force:true,maxRetries:3})
 }
})
