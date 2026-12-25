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


// Native browser proof uses an empty localhost profile and synthetic authority;
// no account, cookie, real message, or external service is accessed. CI must
// exercise native Chrome (an unavailable local executable is explicitly skip).
test('native Chromium documents cannot simultaneously own a cloned seller pending namespace',{timeout:50000,skip:!chrome&&process.env.CI!=='true'?'No executable Chromium/Chrome in this local environment':false},async t=>{
 assert.ok(chrome,'Chrome is required for the CI seller tab-ownership regression')
 const sources=new Map()
 for(const name of ['seller-verified-pending-identity.mjs','seller-pending-tab-lease.mjs','message-request-outcome.mjs','verified-conversation-draft-store.mjs','conversation-drafts.mjs']){
  sources.set('/'+name,await readFile(new URL('../src/utils/'+name,import.meta.url)))
 }
 const server=createServer((req,res)=>{
  if(sources.has(req.url)){res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'});res.end(sources.get(req.url))}
  else if(req.url==='/'){res.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});res.end('<!doctype html><title>Isolated seller tab fixture</title>')}
  else {res.writeHead(404);res.end()}
 })
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const origin='http://127.0.0.1:'+server.address().port, profile=await mkdtemp(join(tmpdir(),'koshop-seller-tab-chrome-'))
 let child,stderr='',closed,closedSettled=false,exited=false,launchFailure=null,exitDescription=''
 const tabs=[]
 try{
  child=spawn(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']})
  child.stderr.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-3000)})
  child.once('error',error=>{launchFailure=error;exited=true})
  child.once('exit',(code,signal)=>{exited=true;exitDescription='code='+code+' signal='+signal})
  closed=new Promise(resolve=>child.once('close',()=>{closedSettled=true;resolve()}))
  const failed=()=>launchFailure?Error('Chrome launch failed: '+launchFailure.message):exited?Error('Chrome exited before readiness: '+exitDescription+' '+stderr):null
  const port=await eventually(async()=>{
   const file=await readFile(join(profile,'DevToolsActivePort'),'utf8'),value=Number(file.split('\n')[0])
   if(!Number.isInteger(value)||value<1||value>65535)return 0
   const response=await fetch('http://127.0.0.1:'+value+'/json/version',{signal:AbortSignal.timeout(500)})
   if(!response.ok)return 0
   const info=await response.json();return typeof info.webSocketDebuggerUrl==='string'?value:0
  },'Chrome debugging port',{timeoutMs:20000,fatal:failed})
  for(let i=0;i<3;i++){
   const response=await fetch('http://127.0.0.1:'+port+'/json/new?'+origin+'/',{method:'PUT'})
   assert.equal(response.ok,true)
   const target=await response.json(),tab=await connectCdp(target.webSocketDebuggerUrl);tabs.push(tab)
   await eventually(()=>tab.eval('location.origin === '+JSON.stringify(origin)),'fixture origin')
   assert.equal(await tab.eval('isSecureContext && typeof navigator.locks?.request === "function"'),true)
   await tab.eval("import('/seller-verified-pending-identity.mjs').then(module=>{window.lookups=0;window.identity=module.createSellerVerifiedPendingIdentity(()=>true,async()=>{window.lookups++;return {ok:true,status:200,json:async()=>({ok:true,scope:'a'.repeat(64)})}});return true})")
  }
  const [a,b,c]=tabs
  const allocate=token=>"(async()=>{try{const owner=await window.identity.get();return {ok:true,id:await owner.requests.getOrCreateIdempotencyKey('42','text',{content:'synthetic same contents'},100,()=>"+JSON.stringify(token)+")}}catch(e){return {ok:false,code:e.code}}})()"
  assert.deepEqual(await a.eval(allocate('original-tab-request')),{ok:true,id:'original-tab-request'})
  const namespace=await a.eval("sessionStorage.getItem('koshop:send-tab-scope')")
  assert.match(namespace,/^[A-Za-z0-9-]{16,64}$/)
  // Reproduce the browser's copied sessionStorage namespace in a genuinely
  // separate native document; both pages share actual origin storage.
  await b.eval("sessionStorage.setItem('koshop:send-tab-scope',"+JSON.stringify(namespace)+");true")
  assert.deepEqual(await b.eval(allocate('unsafe-clone-request')),{ok:false,code:'IDEMPOTENCY_SCOPE_UNAVAILABLE'})
  assert.equal(await b.eval('window.lookups'),0)
  assert.deepEqual(await c.eval(allocate('independent-tab-request')),{ok:true,id:'independent-tab-request'})
  assert.equal(await c.eval("Object.keys(localStorage).filter(k=>k.startsWith('koshop:pending-send:v3:')).length"),2)
  // Page navigation/BFCache role releases its lease. A recovering copied
  // document acquires the old namespace and reconciles the same original ID.
  await a.eval("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));true")
  const recovered=await eventually(async()=>{
   const r=await b.eval(allocate('must-not-replace-original'))
   return r.ok?r:null
  },'re-acquire old scope after pagehide')
  assert.deepEqual(recovered,{ok:true,id:'original-tab-request'})
  assert.deepEqual(await a.eval(allocate('unsafe-restore-request')),{ok:false,code:'IDEMPOTENCY_SCOPE_UNAVAILABLE'})
  assert.equal(await b.eval("Object.keys(localStorage).filter(k=>k.startsWith('koshop:pending-send:v3:')).length"),2)
   await c.eval("sessionStorage.removeItem('koshop:send-tab-scope');true")
   assert.deepEqual(await c.eval(allocate('unsafe-storage-loss')),{ok:false,code:'IDEMPOTENCY_SCOPE_UNAVAILABLE'})
   assert.equal(await c.eval("sessionStorage.getItem('koshop:send-tab-scope')"),null)
   await t.test('native Chromium documents preserve different verified seller drafts under simultaneous IndexedDB edits',async()=>{
    const scope='b'.repeat(64),other='c'.repeat(64)
    for(const tab of [a,b,c])await tab.eval("import('/verified-conversation-draft-store.mjs').then(m=>{window.draftStore=m;return true})")
    const legacyKey='koshop:seller-conversation-drafts:v2:verified:'+scope
    await a.eval("localStorage.setItem("+JSON.stringify(legacyKey)+",JSON.stringify({savedAt:Date.now(),drafts:{'chat-a':'original shadow'},order:['chat-a']}));true")
    const load=scope=>"(async()=>[...await window.draftStore.loadVerifiedDraftsAtomic("+JSON.stringify(scope)+")])()"
    const edit=(chat,content)=>"(async()=>[...await window.draftStore.editVerifiedDraftAtomic("+JSON.stringify(scope)+","+JSON.stringify(chat)+","+JSON.stringify(content)+")])()"
    assert.deepEqual(await Promise.all([a.eval(load(scope)),b.eval(load(scope))]),[[['chat-a','original shadow']],[['chat-a','original shadow']]])
    // Both native renderers held the same initial snapshot. A true
    // transaction (not a lock around each stale renderer map) preserves both.
    await Promise.all([a.eval(edit('chat-a','new A')),b.eval(edit('chat-b','new B'))])
    const expected=[['chat-a','new A'],['chat-b','new B']]
    assert.deepEqual(new Map(await c.eval(load(scope))),new Map(expected))
    await Promise.all([a.eval(edit('chat-a','')),b.eval(edit('chat-b','newer B'))])
    await b.eval("localStorage.setItem("+JSON.stringify(legacyKey)+",JSON.stringify({savedAt:Date.now(),drafts:{'chat-a':'stale old page edit'}}));true")
    assert.deepEqual(await c.eval(load(scope)),[['chat-b','newer B']])
    assert.deepEqual(await c.eval(load(other)),[])
    assert.ok((await c.eval("localStorage.getItem("+JSON.stringify(legacyKey)+")")).includes('stale old page edit'))
    // Actual native IDB transactions: a stale same-chat edit must not
    // silently replace the other document, even with concurrent attempts.
    const cas=(next,expected)=>"(async()=>{try{await window.draftStore.editVerifiedDraftAtomic("+JSON.stringify(scope)+",'chat-b',"+JSON.stringify(next)+",{expectedContent:"+JSON.stringify(expected)+"});return {ok:true}}catch(e){return {ok:false,code:e.code,savedContent:e.savedContent}}})()"
    const outcomes=await Promise.all([a.eval(cas('A same chat','newer B')),b.eval(cas('B same chat','newer B'))])
    assert.equal(outcomes.filter(x=>x.ok).length,1)
    const winner=outcomes[0].ok?'A same chat':'B same chat'
    assert.deepEqual(outcomes.find(x=>!x.ok),{ok:false,code:'DRAFT_CONFLICT',savedContent:winner})
    assert.deepEqual(await c.eval(load(scope)),[['chat-b',winner]])
    assert.deepEqual(await c.eval(cas('third edit',winner)),{ok:true})
    assert.deepEqual(await b.eval(cas('approved stale overwrite',winner)),{ok:false,code:'DRAFT_CONFLICT',savedContent:'third edit'})
    assert.deepEqual(await b.eval(cas('explicit overwrite','third edit')),{ok:true})
    assert.deepEqual(await c.eval(load(scope)),[['chat-b','explicit overwrite']])
   })
 }finally{
  for(const tab of tabs)tab.close()
  if(child&&!exited){child.kill('SIGTERM');await Promise.race([closed,delay(1500)]);if(!exited){child.kill('SIGKILL');await Promise.race([closed,delay(1500)])}}
  if(closed&&!closedSettled){await Promise.race([closed,delay(1500)]);if(!closedSettled)child.stderr?.destroy()}
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true,maxRetries:3})
 }
})

