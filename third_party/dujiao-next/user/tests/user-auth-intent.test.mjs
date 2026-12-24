import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {computed,ref,watch} from 'vue'

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
function response(data){return {data:{data}}}
function fixture(apiOverrides={},initial={}){
  const map=new Map(Object.entries(initial))
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)}
  const routes=[],bindings=[],listeners=new Map()
  const window={addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)}
  const api={login:async()=>response({token:'fixture-token',user:{id:'1'}}),register:async()=>response({token:'fixture-token',user:{id:'1'}}),
    verify2FA:async()=>response({token:'fixture-verified',user:{id:'1'}}),sendVerifyCode:async()=>response({}),
    forgotPassword:async()=>response({}),...apiOverrides}
  const source=readFileSync(new URL('../src/stores/userAuth.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export const /gm,'const ')
  const store=new Function('defineStore','ref','computed','useRouter','userAuthAPI','localStorage','watch','onScopeDispose','bindStorefrontAuthToken','window',
    stripTypeScriptTypes(source)+'\nreturn useUserAuthStore()')((_name,setup)=>setup,ref,computed,()=>({push:path=>routes.push(path),replace:path=>routes.push(path),currentRoute:{value:{meta:{requiresUserAuth:true}}}}),api,storage,watch,()=>{},value=>bindings.push(value),window)
  return {store,storage,routes,bindings,storageEvent:key=>listeners.get('storage')?.({key,storageArea:storage})}
}

test('cancelled or expired 2FA challenge cannot log in when verification settles later',async()=>{
  const verify=deferred()
  const f=fixture({login:async()=>response({requires_totp:true,challenge_token:'fixture-challenge',challenge_expires_at:new Date(Date.now()+60000).toISOString()}),verify2FA:()=>verify.promise})
  const s=f.store
  assert.equal((await s.login({})).requiresTotp,true)
  const pending=s.verify2FA({code:'fixture'})
  s.clearChallenge()
  assert.equal(s.challengeToken.value,'')
  verify.resolve(response({token:'late-token',user:{id:'1'}}))
  await assert.rejects(pending)
  assert.equal(s.token.value,'')
  assert.equal(f.storage.getItem('user_token'),null)
  assert.equal(s.loading.value,false)
})

test('new auth intent owns state and loading; earlier login success cannot override it',async()=>{
  const old=deferred(),current=deferred()
  let count=0
  const f=fixture({login:()=> (++count===1?old:current).promise}),s=f.store
  const a=s.login({}),b=s.login({})
  old.resolve(response({token:'old-token',user:{id:'1'}}))
  await assert.rejects(a)
  assert.equal(s.token.value,'')
  assert.equal(s.loading.value,true)
  current.resolve(response({token:'new-token',user:{id:'2'}}))
  assert.equal((await b).requiresTotp,false)
  assert.equal(s.token.value,'new-token')
  assert.equal(s.user.value.id,'2')
  assert.equal(s.loading.value,false)
})

test('logout clears pending challenge and invalidates delayed auth mutation',async()=>{
  const login=deferred()
  const f=fixture({login:()=>login.promise}),s=f.store
  const running=s.login({})
  s.logout()
  login.resolve(response({requires_totp:true,challenge_token:'late-challenge'}))
  await assert.rejects(running)
  assert.equal(s.challengeToken.value,'')
  assert.equal(s.token.value,'')
  assert.equal(s.user.value,null)
  assert.equal(s.loading.value,false)
  assert.deepEqual(f.routes,['/auth/login'])
})

test('current 2FA completes normally and releases its challenge without cancelling itself',async()=>{
  const f=fixture({login:async()=>response({requires_totp:true,challenge_token:'active-challenge',challenge_expires_at:new Date(Date.now()+60000).toISOString()})})
  const s=f.store
  assert.equal((await s.login({})).requiresTotp,true)
  assert.equal(await s.verify2FA({code:'fixture'}),true)
  assert.equal(s.token.value,'fixture-verified')
  assert.equal(s.challengeToken.value,'')
  assert.equal(s.loading.value,false)
})

test('independent code send cannot release active login loading, stale failure has safe cancellation code',async()=>{
  const old=deferred(),current=deferred(),code=deferred()
  let count=0
  const f=fixture({login:()=> (++count===1?old:current).promise,sendVerifyCode:()=>code.promise}),s=f.store
  const a=s.login({}),b=s.login({}),c=s.sendVerifyCode({})
  code.resolve(response({}))
  assert.equal(await c,true)
  assert.equal(s.loading.value,true)
  old.reject(new Error('old synthetic failure'))
  await assert.rejects(a,error=>error.code==='STALE_AUTH_INTENT'&&!error.message.includes('old synthetic failure'))
  assert.equal(s.loading.value,true)
  current.resolve(response({token:'current-token',user:{id:'2'}}))
  await b
  assert.equal(s.token.value,'current-token')
  assert.equal(s.loading.value,false)
})


test('malformed login success cannot persist phantom bearer or replace an existing valid identity',async()=>{
  for(const invalid of [null,{}, {token:'undefined',user:{id:1}},{token:'bad token',user:{id:1}},
    {token:42,user:{id:1}},{token:'fixture-new'},{token:'fixture-new',user:{id:0}},
    {token:'fixture-new',user:{id:'18446744073709551616'}},{token:'fixture-new',user:[]},
    {requires_totp:'false',token:'fixture-new',user:{id:1}}]){
    let count=0
    const f=fixture({login:async()=>response(++count===1?{token:'valid-token',user:{id:'1'}}:invalid)}),s=f.store
    await s.login({})
    await assert.rejects(s.login({}))
    assert.equal(s.token.value,'valid-token')
    assert.equal(s.user.value.id,'1')
    assert.equal(f.storage.getItem('user_token'),'valid-token')
    assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:'1'})
  }
})

test('2FA requires a real challenge receipt and verification requires a complete identity receipt',async()=>{
  for(const invalid of [{requires_totp:true},{requires_totp:true,challenge_token:'synthetic',challenge_expires_at:'not-a-date'},
    {requires_totp:true,challenge_token:[],challenge_expires_at:new Date(Date.now()+60000).toISOString()}]){
    const f=fixture({login:async()=>response(invalid)})
    await assert.rejects(f.store.login({}))
    assert.equal(f.store.challengeToken.value,'')
    assert.equal(f.store.token.value,'')
  }
  const f=fixture({login:async()=>response({requires_totp:true,challenge_token:'valid-challenge',challenge_expires_at:new Date(Date.now()+60000).toISOString()}),
    verify2FA:async()=>response({token:'fixture-incomplete'})})
  await f.store.login({})
  await assert.rejects(f.store.verify2FA({code:'synthetic'}))
  assert.equal(f.store.token.value,'')
  assert.equal(f.store.challengeToken.value,'valid-challenge')
  assert.equal(f.storage.getItem('user_token'),null)
})

test('tokenless registration does not pair a new profile with an earlier bearer, complete registration works',async()=>{
  const f=fixture({register:async()=>response({user:{id:'2'}})})
  await f.store.login({})
  assert.equal(await f.store.register({}),true)
  assert.equal(f.store.token.value,'fixture-token')
  assert.equal(f.store.user.value.id,'1')
  const valid=fixture({register:async()=>response({token:'registered-token',user:{id:'18446744073709551615'}})})
  assert.equal(await valid.store.register({}),true)
  assert.equal(valid.store.token.value,'registered-token')
  assert.equal(valid.store.user.value.id,'18446744073709551615')
})


test('hydration rejects phantom credential strings and invalid profile shapes',()=>{
  for(const token of ['undefined','null','bad token','']){
    const f=fixture({},{user_token:token,user_profile:'{"id":"1","email":"old@example.invalid"}'})
    assert.equal(f.store.isAuthenticated.value,false)
    assert.equal(f.store.user.value,null)
    assert.equal(f.storage.getItem('user_token'),null)
    assert.equal(f.storage.getItem('user_profile'),null)
  }
  const f=fixture({},{user_token:'valid-token',user_profile:'{"id":0}'})
  assert.equal(f.store.isAuthenticated.value,true)
  assert.equal(f.store.user.value,null)
  assert.equal(f.storage.getItem('user_token'),'valid-token')
})

test('profile synchronization cannot pair old fields with a different verified identity or overwrite another tab token',()=>{
  const f=fixture({},{user_token:'fixture-a',user_profile:'{"id":"1","email":"old@example.invalid","nickname":"old"}'})
  f.store.syncUserProfile({id:2,nickname:'new'})
  assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:2,nickname:'new'})
  f.storage.setItem('user_token','fixture-b')
  f.storage.setItem('user_profile','{"id":3}')
  assert.throws(()=>f.store.syncUserProfile({id:2,nickname:'stale'}))
  assert.equal(f.storage.getItem('user_token'),'fixture-b')
  assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:3})
})


test('cross-tab token replacement clears old reactive identity without deleting new storage and invalidates pending auth',async()=>{
  const oldLogin=deferred()
  const f=fixture({login:()=>oldLogin.promise},{user_token:'fixture-a',user_profile:'{"id":1}'})
  const pending=f.store.login({})
  f.storage.setItem('user_profile','{"id":2}')
  f.storage.setItem('user_token','fixture-b')
  f.storageEvent('user_token')
  assert.equal(f.store.token.value,'')
  assert.equal(f.store.user.value,null)
  assert.equal(f.storage.getItem('user_token'),'fixture-b')
  assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:2})
  assert.equal(f.bindings.at(-1),null)
  assert.equal(f.routes.at(-1),'/auth/login')
  oldLogin.resolve(response({token:'old-result',user:{id:1}}))
  await assert.rejects(pending,error=>error.code==='STALE_AUTH_INTENT')
  assert.equal(f.storage.getItem('user_token'),'fixture-b')
})

test('old-tab logout before storage notification cannot remove another tab session',()=>{
  const f=fixture({},{user_token:'fixture-a',user_profile:'{"id":1}'})
  f.storage.setItem('user_token','fixture-b')
  f.storage.setItem('user_profile','{"id":2}')
  f.store.logout()
  assert.equal(f.store.token.value,'')
  assert.equal(f.storage.getItem('user_token'),'fixture-b')
  assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:2})
})

test('late auth success cannot overwrite a token changed by another tab even before its event',async()=>{
  const result=deferred()
  const f=fixture({login:()=>result.promise},{user_token:'fixture-a',user_profile:'{"id":1}'})
  const pending=f.store.login({})
  f.storage.setItem('user_token','fixture-b')
  f.storage.setItem('user_profile','{"id":2}')
  result.resolve(response({token:'obsolete-success',user:{id:1}}))
  await assert.rejects(pending,error=>error.code==='STALE_AUTH_INTENT')
  assert.equal(f.storage.getItem('user_token'),'fixture-b')
  assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:2})
})

test('local authentication persistence writes bearer last and does not expose half-committed identity',async()=>{
  for(const failedKey of ['user_profile','user_token']){
    const f=fixture({login:async()=>response({token:'fixture-new',user:{id:2}})},
      {user_token:'fixture-old',user_profile:'{"id":1}'})
    const original=f.storage.setItem
    let failed=false
    f.storage.setItem=(key,value)=>{
      if(key===failedKey&&!failed){failed=true;assert.equal(f.storage.getItem('user_token'),null);throw Error('synthetic storage failure')}
      original(key,value)
    }
    await assert.rejects(f.store.login({}),error=>error.code==='AUTH_STORAGE_UNAVAILABLE')
    assert.equal(f.store.token.value,'fixture-old')
    assert.equal(f.store.user.value.id,1)
    assert.equal(f.storage.getItem('user_token'),'fixture-old')
    assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:1})
  }
})

test('if legacy storage restoration fails, no reactive session or mixed bearer survives',async()=>{
  const f=fixture({login:async()=>response({token:'fixture-new',user:{id:2}})},
    {user_token:'fixture-old',user_profile:'{"id":1}'})
  const original=f.storage.setItem
  f.storage.setItem=(key,value)=>{
    if(key==='user_token'&&value==='fixture-new')throw Error('fixture write denied')
    if(key==='user_profile'&&value==='{"id":1}')throw Error('fixture rollback denied')
    original(key,value)
  }
  await assert.rejects(f.store.login({}),error=>error.code==='AUTH_STORAGE_UNAVAILABLE')
  assert.equal(f.store.token.value,'')
  assert.equal(f.store.user.value,null)
  assert.equal(f.storage.getItem('user_token'),null)
})

test('persistence failure observing another tab pair never rolls that pair back',async()=>{
  const f=fixture({login:async()=>response({token:'fixture-new',user:{id:2}})},
    {user_token:'fixture-old',user_profile:'{"id":1}'})
  const original=f.storage.setItem
  f.storage.setItem=(key,value)=>{
    if(key==='user_profile'&&value==='{"id":2}'){
      original('user_profile','{"id":3}')
      original('user_token','fixture-other-tab')
      throw Error('synthetic competing write')
    }
    original(key,value)
  }
  await assert.rejects(f.store.login({}),error=>error.code==='AUTH_STORAGE_UNAVAILABLE')
  assert.equal(f.store.token.value,'')
  assert.equal(f.store.user.value,null)
  assert.equal(f.storage.getItem('user_token'),'fixture-other-tab')
  assert.deepEqual(JSON.parse(f.storage.getItem('user_profile')),{id:3})
})
