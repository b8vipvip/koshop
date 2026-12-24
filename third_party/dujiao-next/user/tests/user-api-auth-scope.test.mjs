import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import http from 'node:http'
import {once} from 'node:events'

function deferred(){
  let resolve
  const promise=new Promise(done=>{resolve=done})
  return {promise,resolve}
}
function fixture(fetchImpl,{schedule=setTimeout,cancel=clearTimeout}={}){
  const values=new Map([['user_token','synthetic-token-a'],['user_profile','{"id":"1"}']])
  const localStorage={getItem:key=>values.get(key)??null,removeItem:key=>values.delete(key),setItem:(key,value)=>values.set(key,value)}
  const window={location:{href:'/account'}}
  const quietConsole={error(){}}
  const i18n={global:{t:key=>key,locale:'zh-CN'}}
  const source=readFileSync(new URL('../src/api/client.ts',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/import\.meta\.env\.VITE_API_BASE_URL/g,"''")
    .replace(/export (interface|const)/g,'$1').replace(/^export \{.*\}$/gm,'').replace(/^export default api$/gm,'')
  const clients=new Function('i18n','fetch','localStorage','window','console','setTimeout','clearTimeout',stripTypeScriptTypes(source)+'\nreturn {api,userApi,bindStorefrontAuthToken:typeof bindStorefrontAuthToken==="function"?bindStorefrontAuthToken:()=>{}}')(i18n,fetchImpl,localStorage,window,quietConsole,schedule,cancel)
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


function controlledDeadline(){
  const active=new Map()
  let sequence=0
  const schedule=(callback,delay)=>{assert.equal(delay,10000);active.set(++sequence,callback);return sequence}
  const cancel=id=>active.delete(id)
  const fire=()=>{assert.equal(active.size,1,'request deadline must remain armed until body settles');const [id,fn]=active.entries().next().value;active.delete(id);fn()}
  return {schedule,cancel,fire,active}
}
function stalled(signal){
  return new Promise((_resolve,reject)=>{
    if(signal.aborted)return reject(signal.reason)
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  })
}
test('successful response body shares the request deadline for JSON and blob',async()=>{
  for(const blob of [false,true]){
    const deadline=controlledDeadline(),draining=deferred()
    const f=fixture(async(_url,{signal})=>({ok:true,status:200,
      [blob?'blob':'json']:()=>{draining.resolve();return stalled(signal)}}),deadline)
    const pending=f.userApi.get('/me/export',{blob})
    await draining.promise
    deadline.fire()
    await assert.rejects(pending,error=>error.message==='common.api.networkError')
    assert.equal(deadline.active.size,0)
    assert.equal(f.localStorage.getItem('user_token'),'synthetic-token-a')
  }
})

test('body deadline preserves current definitive denial and never clears a new account',async()=>{
  for(const switchAccount of [false,true]){
    const deadline=controlledDeadline(),draining=deferred()
    const f=fixture(async(_url,{signal})=>({ok:false,status:401,json:()=>{draining.resolve();return stalled(signal)}}),deadline)
    const pending=f.userApi.get('/me')
    await draining.promise
    if(switchAccount)f.switchAccount()
    deadline.fire()
    await assert.rejects(pending)
    assert.equal(deadline.active.size,0)
    if(switchAccount)f.assertCurrent()
    else assert.equal(f.localStorage.getItem('user_token'),null)
  }
})

test('header deadline and completed JSON both release the timer',async()=>{
  const deadline=controlledDeadline()
  const waiting=fixture(async(_url,{signal})=>stalled(signal),deadline)
  const pending=waiting.userApi.get('/me')
  deadline.fire()
  await assert.rejects(pending,error=>error.message==='common.api.networkError')
  assert.equal(deadline.active.size,0)
  const direct=fixture(async()=>new Response('{"status_code":0,"data":"fixture"}'),deadline)
  assert.equal((await direct.api.get('/products')).data.data,'fixture')
  assert.equal(deadline.active.size,0)
})


test('native fetch aborts a loopback HTTP response that stalls after headers',async()=>{
  const server=http.createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'application/json'})
    res.flushHeaders()
    res.write('{"status_code":0,"data":')
    // Deliberately no end: only the original request deadline may finish it.
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const base='http://127.0.0.1:'+server.address().port
    for(const blob of [false,true]){
      const deadline=controlledDeadline(),draining=deferred()
      const f=fixture(async(url,init)=>{
        const response=await fetch(new URL(url,base),init)
        return {ok:response.ok,status:response.status,body:response.body,
          [blob?'blob':'json']:()=>{const pending=response[blob?'blob':'json']();draining.resolve();return pending}}
      },deadline)
      const pending=f.userApi.get('/me/export',{blob})
      await draining.promise
      deadline.fire()
      await assert.rejects(pending,error=>error.message==='common.api.networkError')
      assert.equal(deadline.active.size,0)
    }
  }finally{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }
})


test('non-success blob response cancels unread body and releases its timer',async()=>{
  const deadline=controlledDeadline()
  let cancelled=false
  const stream=new ReadableStream({cancel(){cancelled=true}})
  const f=fixture(async()=>new Response(stream,{status:503}),deadline)
  await assert.rejects(f.userApi.get('/me/export',{blob:true}))
  assert.equal(cancelled,true)
  assert.equal(deadline.active.size,0)
})

test('auth-flow denial is not a registered-session revocation, including verification-code endpoint',async()=>{
  const authEndpoints=['/auth/send-verify-code','/auth/login','/auth/login/verify-2fa','/auth/register',
    '/auth/telegram/login','/auth/telegram/miniapp/login','/auth/telegram/oidc/start','/auth/telegram/oidc/callback','/auth/forgot-password']
  for(const status of [200,401]){
    for(const path of authEndpoints){
      const f=fixture(async()=>new Response('{"status_code":401,"msg":"fixture rejection"}',{status}))
      await assert.rejects(f.userApi.post(path,{}))
      assert.equal(f.localStorage.getItem('user_token'),'synthetic-token-a',path)
      assert.equal(f.window.location.href,'/account')
    }
  }
  const unrelated=fixture(async()=>new Response('{"status_code":401}',{status:401}))
  await assert.rejects(unrelated.userApi.get('/auth/login-unrelated'))
  assert.equal(unrelated.localStorage.getItem('user_token'),null,'unrelated path must not inherit login exemption')
})

test('successful HTTP status with malformed JSON shape is never a business success',async()=>{
  for(const body of ['null','[]','42','"fixture"','{"status_code":"0"}','{"status_code":null}']){
    const f=fixture(async()=>new Response(body,{status:200}))
    await assert.rejects(f.userApi.get('/me'),error=>error.message==='common.api.responseMissing')
    assert.equal(f.localStorage.getItem('user_token'),'synthetic-token-a')
  }
  const legacy=fixture(async()=>new Response('{"data":{"id":1}}'))
  assert.deepEqual((await legacy.userApi.get('/me')).data.data,{id:1})
})


test('old tab cannot dispatch with newer storage account before the storage event and credential flows inherit no bearer',async()=>{
  const calls=[]
  const f=fixture(async(url,options)=>{
    calls.push({url,auth:new Headers(options.headers).get('authorization')})
    return new Response('{"status_code":0,"data":{"id":2}}')
  })
  f.bindStorefrontAuthToken('synthetic-token-a')
  f.switchAccount()
  await assert.rejects(f.userApi.get('/me'),err=>err.code==='STALE_AUTH_SCOPE')
  assert.deepEqual(calls,[])
  await f.userApi.post('/auth/login',{email:'synthetic'})
  assert.equal(calls[0].auth,null)
  f.bindStorefrontAuthToken('synthetic-token-b')
  await f.userApi.get('/me')
  assert.equal(calls[1].auth,'Bearer synthetic-token-b')
})

test('tab binding generation invalidates A→B→A requests even when current storage token equals original',async()=>{
  const delayed=deferred()
  const f=fixture(async()=>delayed.promise)
  f.bindStorefrontAuthToken('synthetic-token-a')
  const old=f.userApi.get('/me')
  f.switchAccount()
  f.bindStorefrontAuthToken('synthetic-token-b')
  f.localStorage.setItem('user_token','synthetic-token-a')
  f.bindStorefrontAuthToken('synthetic-token-a')
  delayed.resolve(new Response('{"status_code":0,"data":{"id":1}}'))
  await assert.rejects(old,error=>error.code==='STALE_AUTH_SCOPE')
})
