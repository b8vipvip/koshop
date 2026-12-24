import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function deferred(){
  let resolve
  const promise=new Promise(done=>{resolve=done})
  return {promise,resolve}
}
function fixture(fetchImpl){
  const values=new Map([['user_token','synthetic-token-a'],['user_profile','{"id":"1"}']])
  const localStorage={getItem:key=>values.get(key)??null,removeItem:key=>values.delete(key),setItem:(key,value)=>values.set(key,value)}
  const window={location:{href:'/account'}}
  const quietConsole={error(){}}
  const i18n={global:{t:key=>key,locale:'zh-CN'}}
  const source=readFileSync(new URL('../src/api/client.ts',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/import\.meta\.env\.VITE_API_BASE_URL/g,"''")
    .replace(/export (interface|const)/g,'$1').replace(/^export \{.*\}$/gm,'').replace(/^export default api$/gm,'')
  const clients=new Function('i18n','fetch','localStorage','window','console',stripTypeScriptTypes(source)+'\nreturn {api,userApi}')(i18n,fetchImpl,localStorage,window,quietConsole)
  const switchAccount=()=>{localStorage.setItem('user_token','synthetic-token-b');localStorage.setItem('user_profile','{"id":"2"}')}
  const assertCurrent=()=>{assert.equal(localStorage.getItem('user_token'),'synthetic-token-b');assert.equal(localStorage.getItem('user_profile'),'{"id":"2"}');assert.equal(window.location.href,'/account')}
  return {...clients,localStorage,window,switchAccount,assertCurrent}
}

test('delayed unauthorized response from old account cannot clear the new account',async()=>{
  for(const variant of ['http-json','http-invalid-json','business-401']){
    const header=deferred()
    const f=fixture(async()=>header.promise)
    const pending=f.userApi.get('/me')
    f.switchAccount()
    const response=variant==='http-invalid-json'?new Response('not json',{status:401})
      :new Response(JSON.stringify({status_code:401,msg:'fixture denial'}),{status:variant==='business-401'?200:401})
    header.resolve(response)
    await assert.rejects(pending)
    f.assertCurrent()
  }
})

test('successful or denied body completing after account change cannot publish old data or revoke new identity',async()=>{
  for(const denied of [false,true]){
    const body=deferred(),draining=deferred()
    const f=fixture(async()=>({ok:!denied,status:denied?401:200,json:()=>{draining.resolve();return body.promise}}))
    const pending=f.userApi.get('/me')
    await draining.promise
    f.switchAccount()
    body.resolve({status_code:denied?401:0,data:{id:'1'}})
    await assert.rejects(pending)
    f.assertCurrent()
  }
})

test('current unauthorized authenticated request still clears the matching session',async()=>{
  const f=fixture(async()=>new Response(JSON.stringify({status_code:401}),{status:401}))
  await assert.rejects(f.userApi.get('/me'))
  assert.equal(f.localStorage.getItem('user_token'),null)
  assert.equal(f.localStorage.getItem('user_profile'),null)
  assert.equal(f.window.location.href,'/auth/login')
})

test('private blob completion is scoped and public requests are unaffected by account changes',async()=>{
  const body=deferred(),draining=deferred()
  const f=fixture(async()=>({ok:true,status:200,blob:()=>{draining.resolve();return body.promise}}))
  const pending=f.userApi.get('/me/export',{blob:true})
  await draining.promise
  f.switchAccount()
  body.resolve(new Blob(['synthetic private export']))
  await assert.rejects(pending,error=>error.code==='STALE_AUTH_SCOPE')
  f.assertCurrent()

  const publicResponse=deferred()
  const publicView=fixture(async()=>publicResponse.promise)
  const publicPending=publicView.api.get('/products')
  publicView.switchAccount()
  publicResponse.resolve(new Response(JSON.stringify({status_code:0,data:['public catalog']})))
  const {data}=await publicPending
  assert.deepEqual(data.data,['public catalog'])
  publicView.assertCurrent()
})
