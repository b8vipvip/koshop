import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {computed,ref} from 'vue'

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
function response(data){return {data:{data}}}
function fixture(apiOverrides={}){
  const map=new Map()
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)}
  const routes=[]
  const api={login:async()=>response({token:'fixture-token',user:{id:'1'}}),register:async()=>response({token:'fixture-token',user:{id:'1'}}),
    verify2FA:async()=>response({token:'fixture-verified',user:{id:'1'}}),sendVerifyCode:async()=>response({}),
    forgotPassword:async()=>response({}),...apiOverrides}
  const source=readFileSync(new URL('../src/stores/userAuth.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export const /gm,'const ')
  const store=new Function('defineStore','ref','computed','useRouter','userAuthAPI','localStorage',
    stripTypeScriptTypes(source)+'\nreturn useUserAuthStore()')((_name,setup)=>setup,ref,computed,()=>({push:path=>routes.push(path)}),api,storage)
  return {store,storage,routes}
}

test('cancelled or expired 2FA challenge cannot log in when verification settles later',async()=>{
  const verify=deferred()
  const f=fixture({login:async()=>response({requires_totp:true,challenge_token:'fixture-challenge',challenge_expires_at:'fixture-expiry'}),verify2FA:()=>verify.promise})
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
  const f=fixture({login:async()=>response({requires_totp:true,challenge_token:'active-challenge',challenge_expires_at:'expiry'})})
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
