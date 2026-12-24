import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function authFixture(storage){
  const raw=readFileSync(new URL('../src/auth.ts',import.meta.url),'utf8')
  const code=stripTypeScriptTypes(raw.replace(/^import.*$/gm,'').replace(/export /g,''))
  const calls=[],navigation=[],listeners={}
  const window={fetch:(url,init)=>new Promise((resolve,reject)=>calls.push({url,init,resolve,reject})),localStorage:storage,addEventListener:(type,fn)=>{listeners[type]=fn}}
  const location={pathname:'/'}
  const auth=new Function('ref','navigate','window','location',code+
    ';return {currentUser,authReady,authMessage,logoutPending:typeof logoutPending==="undefined"?{value:false}:logoutPending,logoutError:typeof logoutError==="undefined"?{value:""}:logoutError,checkAuth,logout,accept:typeof acceptLogin==="function"?acceptLogin:user=>{currentUser.value=user}}')(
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
  await old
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
  const acceptLogin=user=>{if(!user?.username)return false;state.currentUser.value=user;return true}
  const checkAuth=async()=>false
  const submit=new Function('username','password','loading','message','authMessage','currentUser','acceptLogin','checkAuth','navigate','fetch',code+';return submit')(
    state.username,state.password,state.loading,state.message,state.authMessage,state.currentUser,acceptLogin,checkAuth,path=>navigation.push(path),fetch)
  const first=submit(),second=submit()
  assert.equal(calls.length,1)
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
 b.calls[1].resolve(response(401,null));await old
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
