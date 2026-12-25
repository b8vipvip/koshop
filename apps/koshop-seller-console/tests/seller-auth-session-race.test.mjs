import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function authFixture(storage){
  const raw=readFileSync(new URL('../src/auth.ts',import.meta.url),'utf8')
  const code=stripTypeScriptTypes(raw.replace(/^import.*$/gm,'').replace(/export /g,''))
  const calls=[],navigation=[],listeners={}
  const window={fetch:(url,init)=>new Promise((resolve,reject)=>calls.push({url,init,resolve,reject})),localStorage:storage,addEventListener:(type,fn)=>{listeners[type]=fn}}
  const location={pathname:'/',origin:'https://seller.fixture.invalid'}
  const auth=new Function('ref','navigate','window','location',code+
    ';return {currentUser,authReady,authMessage,sellerPageGeneration,logoutPending:typeof logoutPending==="undefined"?{value:false}:logoutPending,logoutError:typeof logoutError==="undefined"?{value:""}:logoutError,checkAuth,logout,captureSellerLoginAttempt:typeof captureSellerLoginAttempt==="function"?captureSellerLoginAttempt:()=>()=>true,confirmSellerLogin:typeof confirmSellerLogin==="function"?confirmSellerLogin:async(user,binding)=>{acceptLogin(user,binding);return checkAuth()},accept:typeof acceptLogin==="function"?acceptLogin:user=>{currentUser.value=user}}')(
    value=>({value}),path=>{navigation.push(path);location.pathname=path},window,location)
  return {...auth,window,location,calls,navigation,storageEvent:key=>listeners.storage?.({key})}
}
const response=(status,user,ok=status===200)=>({status,ok:status===200,json:async()=>({ok,user})})

test('stale protected request 401 cannot log out a newer seller session',async()=>{
  const f=authFixture()
  f.accept({username:'first'})
  const old=f.window.fetch('/api/koshop-seller/messages')
  f.accept({username:'second'})
  f.calls[0].resolve(response(401,null))
  await assert.rejects(old,e=>e.name==='AbortError')
  assert.equal(f.currentUser.value.username,'second')
  assert.deepEqual(f.navigation,[])
  const current=f.window.fetch('/api/koshop-seller/messages')
  f.calls[1].resolve(response(401,null))
  await current
  assert.equal(f.currentUser.value,null)
  assert.deepEqual(f.navigation,['/login'])
})

test('stale auth checks and logout responses cannot supersede a newer login',async()=>{
  const f=authFixture()
  f.accept({username:'first'})
  const old=f.checkAuth(), newer=f.checkAuth()
  f.calls[1].resolve(response(200,{username:'first'}));await newer
  f.accept({username:'second'})
  f.calls[0].resolve(response(200,{username:'first'}));await old
  assert.equal(f.currentUser.value.username,'second')
  const logout=f.logout()
  f.accept({username:'third'})
  f.calls[2].resolve(response(200,null));await logout
  assert.equal(f.currentUser.value.username,'third')
  assert.deepEqual(f.navigation,[])
})

test('login submit blocks a second form submission and does not navigate after failed auth verification',async()=>{
  const raw=readFileSync(new URL('../src/pages/LoginPage.vue',import.meta.url),'utf8')
  const code=stripTypeScriptTypes(raw.slice(raw.indexOf('async function submit('),raw.indexOf('</script>')))
  const calls=[],navigation=[]
  const state={username:{value:'fixture'},password:{value:'synthetic'},loading:{value:false},message:{value:''},authMessage:{value:''},currentUser:{value:null}}
  const fetch=(url,init)=>new Promise(resolve=>calls.push({url,init,resolve}))
  const captureSellerLoginAttempt=()=>()=>true
  const confirmSellerLogin=async()=>false
  const submit=new Function('username','password','loading','message','authMessage','captureSellerLoginAttempt','confirmSellerLogin','acceptLogin','checkAuth','fetch',code+';return submit')(
    state.username,state.password,state.loading,state.message,state.authMessage,captureSellerLoginAttempt,confirmSellerLogin,()=>true,async()=>false,fetch)
  const first=submit(),second=submit()
  assert.equal(calls.length,1)
  assert.equal(calls[0].init.redirect,'error')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
  calls[0].resolve({ok:true,json:async()=>({ok:true,user:{username:'fixture'}})})
  await Promise.all([first,second])
  assert.equal(state.message.value,'登录状态验证失败，请重试')
  assert.deepEqual(navigation,[])
})

test('HTTP200 auth check requires explicit success and a valid seller user', async()=>{
  for(const invalid of [response(200,{username:'fake'},false),response(200,{}),response(200,true),response(200,{username:'   '})]){
    const f=authFixture()
    const checking=f.checkAuth();f.calls[0].resolve(invalid)
    assert.equal(await checking,false)
    assert.equal(f.currentUser.value,null)
    assert.deepEqual(f.navigation,['/login'])
  }
  const valid=authFixture(),checking=valid.checkAuth()
  valid.calls[0].resolve(response(200,{username:'fixture'}))
  assert.equal(await checking,true)
  assert.equal(valid.currentUser.value.username,'fixture')
})

test('logout is single-flight and does not pretend success on HTTP or business failure', async()=>{
  const f=authFixture();f.accept({username:'fixture'})
  const first=f.logout(),second=f.logout()
  assert.equal(f.calls.length,1);assert.equal(await second,false)
  f.calls[0].resolve(response(503,null));assert.equal(await first,false)
  assert.equal(f.currentUser.value.username,'fixture');assert.deepEqual(f.navigation,[])
  assert.match(f.logoutError.value,/尚未确认/);assert.equal(f.logoutPending.value,false)
  const again=f.logout();f.calls[1].resolve(response(200,null,false))
  assert.equal(await again,false);assert.equal(f.currentUser.value.username,'fixture')
  const last=f.logout();f.calls[2].resolve(response(200,null))
  assert.equal(await last,true);assert.equal(f.currentUser.value,null);assert.deepEqual(f.navigation,['/login'])
})

test('rejected logout remains retryable and a newer login clears the old error',async()=>{
  const f=authFixture();f.accept({username:'first'})
  const failed=f.logout();f.calls[0].reject(new Error('fixture offline'));assert.equal(await failed,false)
  assert.equal(f.currentUser.value.username,'first');assert.match(f.logoutError.value,/尚未确认/)
  f.accept({username:'second'})
  assert.equal(f.logoutError.value,'');assert.equal(f.logoutPending.value,false)
})

test('settings logout stays available outside loading or upstream error branches',()=>{
  const raw=readFileSync(new URL('../src/pages/DataPage.vue',import.meta.url),'utf8')
  assert.match(raw,/<\/template>\s*<section v-if="kind==='settings'" class="logout-controls">/)
  assert.ok(raw.includes(':disabled="logoutPending"'))
  assert.ok(raw.includes('v-if="logoutError"'))
})

test('invalid login user is rejected without replacing an existing authenticated identity',()=>{
  const f=authFixture()
  assert.equal(f.accept({username:'fixture'}),true)
  for(const invalid of [null,{},true,{username:'   '},{username:[]}]){
    assert.equal(f.accept(invalid),false)
    assert.equal(f.currentUser.value.username,'fixture')
  }
})

test('single failed HTTP logout never navigates away as if session were revoked',async()=>{
  const f=authFixture();f.accept({username:'fixture'})
  const pending=f.logout();f.calls[0].resolve(response(503,null))
  await pending
  assert.equal(f.currentUser.value?.username,'fixture')
  assert.deepEqual(f.navigation,[])
})

function sharedStorage(){
 const values=new Map()
 return {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),values}
}
test('cross-tab account change hides old account and blocks stale dispatch before storage event',async()=>{
 const storage=sharedStorage(),a=authFixture(storage);a.accept({username:'first'})
 const b=authFixture(storage),initial=b.checkAuth()
 b.calls[0].resolve(response(200,{username:'first'}));await initial
 const old=b.window.fetch('/api/koshop-seller/messages')
 a.accept({username:'second'})
 // Browser storage events can arrive later than a user click.
 const stale=b.window.fetch('/api/koshop-seller/messages',{method:'POST'})
 stale.catch(()=>{})
 assert.equal(b.calls.length,3,'only the new /auth/me is dispatched')
 assert.equal(b.calls[2].url,'/api/koshop-seller/auth/me')
 await assert.rejects(stale,/登录状态已变更/)
 assert.equal(b.currentUser.value,null)
 assert.equal(b.authReady.value,false)
 b.calls[1].resolve(response(401,null));await assert.rejects(old,e=>e.name==='AbortError')
 assert.deepEqual(b.navigation,[])
 b.calls[2].resolve(response(200,{username:'second'}))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(b.currentUser.value.username,'second')
 assert.equal(b.authReady.value,true)
 const current=b.window.fetch('/api/koshop-seller/messages')
 b.calls[3].resolve(response(200,null));await current
 assert.equal(storage.values.size,1)
 assert.ok(![...storage.values.values()][0].includes('first'))
 assert.ok(![...storage.values.values()][0].includes('second'))
})
test('cross-tab logout event revalidates the shared cookie without revealing old data',async()=>{
 const storage=sharedStorage(),a=authFixture(storage);a.accept({username:'first'})
 const b=authFixture(storage),initial=b.checkAuth()
 b.calls[0].resolve(response(200,{username:'first'}));await initial
 const logout=a.logout();a.calls[0].resolve(response(200,null));await logout
 b.storageEvent('koshop:seller-auth-change:v1')
 assert.equal(b.currentUser.value,null)
 assert.equal(b.authReady.value,false)
 assert.equal(b.calls[1].url,'/api/koshop-seller/auth/me')
 await assert.rejects(b.window.fetch('/api/koshop-seller/messages'),/登录状态已变更/)
 assert.equal(b.calls.length,2)
 b.calls[1].resolve(response(401,null));await new Promise(resolve=>setImmediate(resolve))
 assert.equal(b.authReady.value,true)
 assert.deepEqual(b.navigation,['/login'])
})
test('storage unavailable does not make ordinary same-tab login fail',async()=>{
 const f=authFixture({getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}})
 f.accept({username:'fixture'})
 const check=f.checkAuth();f.calls[0].resolve(response(200,{username:'fixture'}))
 assert.equal(await check,true)
 assert.equal(f.currentUser.value.username,'fixture')
})

test('logout from a stale tab revalidates before touching the newly shared cookie',async()=>{
 const storage=sharedStorage(),a=authFixture(storage);a.accept({username:'first'})
 const b=authFixture(storage),initial=b.checkAuth()
 b.calls[0].resolve(response(200,{username:'first'}));await initial
 a.accept({username:'other'})
 assert.equal(await b.logout(),false)
 assert.equal(b.calls.length,2)
 assert.equal(b.calls[1].url,'/api/koshop-seller/auth/me')
 assert.equal(b.currentUser.value,null)
 b.calls[1].resolve(response(200,{username:'other'}))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(b.currentUser.value.username,'other')
})

test('late logout response does not publish an obsolete account change before the storage event',async()=>{
 const storage=sharedStorage(),a=authFixture(storage);a.accept({username:'first'})
 const b=authFixture(storage),initial=b.checkAuth()
 b.calls[0].resolve(response(200,{username:'first'}));await initial
 const pending=b.logout()
 a.accept({username:'other'})
 const marker=storage.getItem('koshop:seller-auth-change:v1')
 b.calls[1].resolve(response(200,null))
 assert.equal(await pending,false)
 assert.equal(storage.getItem('koshop:seller-auth-change:v1'),marker)
 assert.deepEqual(b.navigation,[])
 assert.equal(b.calls[2].url,'/api/koshop-seller/auth/me')
 b.calls[2].resolve(response(200,{username:'other'}));await new Promise(resolve=>setImmediate(resolve))
 assert.equal(b.currentUser.value.username,'other')
})

const bindingA='a'.repeat(64),bindingB='b'.repeat(64)
const boundResponse=(user,binding)=>({status:200,ok:true,json:async()=>({ok:true,user,sessionBinding:binding})})
const bindingMismatch=()=>({status:409,ok:false,headers:new Headers({'x-koshop-seller-session-changed':'1'}),json:async()=>({ok:false})})
test('seller view binding attaches only to protected same-origin requests and revalidates stale cookie responses',async()=>{
 const f=authFixture()
 assert.equal(f.accept({username:'fixture'},bindingA),true)
 const pending=f.window.fetch('/api/koshop-seller/messages',{method:'POST',headers:{'content-type':'application/json'}})
 assert.equal(new Headers(f.calls[0].init.headers).get('x-koshop-seller-session-binding'),bindingA)
 assert.equal(new Headers(f.calls[0].init.headers).get('content-type'),'application/json')
 assert.equal(f.calls[0].init.redirect,'error')
 f.calls[0].resolve(bindingMismatch());await pending
 assert.equal(f.currentUser.value,null)
 assert.equal(f.authReady.value,false)
 assert.equal(f.calls[1].url,'/api/koshop-seller/auth/me')
 assert.equal(new Headers(f.calls[1].init.headers).has('x-koshop-seller-session-binding'),false)
 f.calls[1].resolve(boundResponse({username:'fixture'},bindingB));await new Promise(resolve=>setImmediate(resolve))
 assert.equal(f.currentUser.value.username,'fixture')
 const local=f.window.fetch(new URL('https://seller.fixture.invalid/api/koshop-seller/dashboard'))
 assert.equal(new Headers(f.calls[2].init.headers).get('x-koshop-seller-session-binding'),bindingB)
 f.calls[2].resolve(response(200,null));await local
 const remote=f.window.fetch('https://outside.invalid/api/koshop-seller/dashboard')
 assert.equal(new Headers(f.calls[3].init?.headers).has('x-koshop-seller-session-binding'),false)
 assert.equal(f.calls[3].init?.credentials,undefined)
 f.calls[3].resolve(response(200,null));await remote
})
test('bound logout mismatch triggers revalidation rather than local false success',async()=>{
 const f=authFixture();f.accept({username:'fixture'},bindingA)
 const logout=f.logout()
 assert.equal(new Headers(f.calls[0].init.headers).get('x-koshop-seller-session-binding'),bindingA)
 f.calls[0].resolve(bindingMismatch())
 assert.equal(await logout,false)
 assert.equal(f.currentUser.value,null)
 assert.equal(f.authReady.value,false)
 assert.equal(f.calls[1].url,'/api/koshop-seller/auth/me')
 f.calls[1].resolve(boundResponse({username:'fixture'},bindingB));await new Promise(resolve=>setImmediate(resolve))
 assert.equal(f.currentUser.value.username,'fixture')
 assert.deepEqual(f.navigation,[])
})
test('malformed explicit binding cannot authenticate while older API omission remains compatible',async()=>{
 const f=authFixture()
 assert.equal(f.accept({username:'fixture'},'invalid'),false)
 const checked=f.checkAuth();f.calls[0].resolve(boundResponse({username:'fixture'},'invalid'))
 assert.equal(await checked,false)
 assert.equal(f.currentUser.value,null)
 const legacy=f.checkAuth();f.calls[1].resolve(response(200,{username:'legacy'}))
 assert.equal(await legacy,true)
 const request=f.window.fetch('/api/koshop-seller/dashboard')
 assert.equal(new Headers(f.calls[2].init.headers).has('x-koshop-seller-session-binding'),false)
 f.calls[2].resolve(response(200,null));await request
})


test('HTTP200 or network failure from an older seller generation never reaches the new view',async()=>{
 const f=authFixture();f.accept({username:'first'},bindingA)
 const oldRead=f.window.fetch('/api/koshop-seller/messages')
 const oldWrite=f.window.fetch('/api/koshop-seller/messages',{method:'POST'})
 const oldNetwork=f.window.fetch('/api/koshop-seller/messages')
 f.accept({username:'second'},bindingB)
 f.calls[0].resolve(response(200,{username:'first',message:'private-fixture'}))
 f.calls[1].resolve(response(200,{username:'first',message:'committed-fixture'}))
 f.calls[2].reject(Error('network fixture'))
 for(const pending of [oldRead,oldWrite,oldNetwork])await assert.rejects(pending,e=>e.name==='AbortError')
 assert.equal(f.currentUser.value.username,'second')
 assert.deepEqual(f.navigation,[])
})

test('global wrapper leaves unrelated or normalized-outside routes credential policy untouched',async()=>{
 const f=authFixture();f.accept({username:'fixture'},bindingA)
 const init={credentials:'omit',headers:{'x-fixture':'yes'}}
 const remote=f.window.fetch('https://outside.invalid/api/koshop-seller/dashboard',init)
 assert.equal(f.calls[0].init,init)
 f.calls[0].resolve(response(200,null));await remote
 const escaped=f.window.fetch('/api/koshop-seller/../external')
 assert.equal(f.calls[1].init,undefined)
 f.calls[1].resolve(response(200,null));await escaped
})


test('login confirmation requires exact cookie user and binding before accepting or publishing newer identity',async()=>{
 const f=authFixture();f.location.pathname='/login'
 const attempt=f.captureSellerLoginAttempt()
 const mismatch=f.confirmSellerLogin({username:'fixture'},bindingA,attempt)
 assert.equal(f.calls[0].url,'/api/koshop-seller/auth/me')
 assert.equal(f.calls[0].init.redirect,'error');assert.ok(f.calls[0].init.signal instanceof AbortSignal)
 f.calls[0].resolve(boundResponse({username:'fixture'},bindingB))
 assert.equal(await mismatch,false);assert.equal(f.currentUser.value,null);assert.equal(f.location.pathname,'/login')
 const valid=f.confirmSellerLogin({username:'fixture'},bindingA,f.captureSellerLoginAttempt())
 f.calls[1].resolve(boundResponse({username:'fixture'},bindingA))
 assert.equal(await valid,true);assert.equal(f.currentUser.value.username,'fixture');assert.equal(f.location.pathname,'/')
})

test('late login response from an obsolete generation cannot supersede newer seller login',async()=>{
 const f=authFixture(),old=f.captureSellerLoginAttempt()
 f.accept({username:'newer'},bindingB)
 const pending=f.confirmSellerLogin({username:'old'},bindingA,old)
 if(f.calls.length)f.calls[0].resolve(boundResponse({username:'old'},bindingA))
 assert.equal(await pending,false)
 assert.equal(f.calls.length,0);assert.equal(f.currentUser.value.username,'newer')
})

test('seller auth and legacy protected requests reject redirects while unrelated requests remain untouched',async()=>{
 const f=authFixture();f.accept({username:'legacy'})
 const legacy=f.window.fetch('/api/koshop-seller/messages')
 assert.equal(f.calls[0].init.redirect,'error');f.calls[0].resolve(response(200,null));await legacy
 const logout=f.logout();assert.equal(f.calls[1].init.redirect,'error');assert.ok(f.calls[1].init.signal instanceof AbortSignal)
 f.calls[1].resolve(response(200,null));await logout
 const remote=f.window.fetch('https://outside.invalid/example',{redirect:'follow',credentials:'omit'})
 assert.equal(f.calls[2].init.redirect,'follow');f.calls[2].resolve(response(200,null));await remote
})


test('protected page ownership advances even when the same seller logs in again',()=>{
 const f=authFixture()
 f.accept({username:'A'})
 const before=f.sellerPageGeneration.value
 const orig=f.captureSellerLoginAttempt()
 f.accept({username:'B'});f.accept({username:'A'})
 assert.ok(f.sellerPageGeneration.value>before)
 assert.equal(orig(),false)
 const relogin=f.sellerPageGeneration.value
 f.accept({username:'A'})
 assert.ok(f.sellerPageGeneration.value>relogin)
 const app=readFileSync(new URL('../src/App.vue',import.meta.url),'utf8')
 const detail=readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
 assert.match(app,/:key="route.path === '\/login' \? 'login' : sellerPageGeneration"/)
 assert.match(detail,/isSellerPageCurrent = \(\) => typeof pageSeller === 'string' && Boolean\(pageSeller.trim\(\)\) && currentSellerSession\(\) && currentUser.value\?\.username === pageSeller/)
 assert.match(detail,/createSellerVerifiedPendingIdentity\(isSellerPageCurrent\)/)
})


test('completed failed auth probe cannot dispatch protected reads, mutations or logout under an unverified shared cookie',async()=>{
 for(const status of [401,503]){
  const f=authFixture()
  const checked=f.checkAuth()
  f.calls[0].resolve(response(status,null));assert.equal(await checked,false)
  assert.equal(f.authReady.value,true);assert.equal(f.currentUser.value,null)
  for(const [route,method] of [['/api/koshop-seller/messages/conversations','GET'],['/api/koshop-seller/messages/conversations/7/messages','POST'],['/api/koshop-seller/auth/logout','POST']]){
   await assert.rejects(f.window.fetch(route,{method}),/登录状态已变更/)
  }
  assert.equal(await f.logout(),false)
  assert.equal(f.calls.length,1,'no request can use an unverified cookie')
 }
})
test('valid verified seller and its explicit logout keep existing session binding; stale callback after logout is blocked',async()=>{
 const f=authFixture()
 const binding='a'.repeat(64)
 const ready=f.checkAuth()
 f.calls[0].resolve({ok:true,status:200,json:async()=>({ok:true,user:{username:'fixture'},sessionBinding:binding})})
 assert.equal(await ready,true)
 const valid=f.window.fetch('/api/koshop-seller/messages/conversations/7/messages',{method:'POST'})
 assert.equal(new Headers(f.calls[1].init.headers).get('x-koshop-seller-session-binding'),binding)
 f.calls[1].resolve(response(200,null));await valid
 const loggingOut=f.logout()
 assert.equal(new Headers(f.calls[2].init.headers).get('x-koshop-seller-session-binding'),binding)
 f.calls[2].resolve(response(200,null));assert.equal(await loggingOut,true)
 assert.equal(f.authReady.value,true);assert.equal(f.currentUser.value,null)
 await assert.rejects(f.window.fetch('/api/koshop-seller/messages/conversations/7/messages',{method:'POST'}),/登录状态已变更/)
 assert.equal(await f.logout(),false);assert.equal(f.calls.length,3)
})
test('login and auth/me remain usable without seller identity, but direct logout route is protected and bound',async()=>{
 const f=authFixture()
 const login=f.window.fetch('/api/koshop-seller/auth/login',{method:'POST'})
 assert.equal(f.calls.length,1)
 f.calls[0].resolve(response(200,null));await login
 const binding='b'.repeat(64)
 const check=f.checkAuth()
 f.calls[1].resolve({ok:true,status:200,json:async()=>({ok:true,user:{username:'fixture'},sessionBinding:binding})});await check
 const direct=f.window.fetch('/api/koshop-seller/auth/logout',{method:'POST'})
 assert.equal(new Headers(f.calls[2].init.headers).get('x-koshop-seller-session-binding'),binding)
 f.calls[2].resolve(response(200,null));await direct
})
