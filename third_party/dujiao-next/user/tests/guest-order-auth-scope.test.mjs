import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'

function fixture(){
  const values=new Map([['user_token','synthetic-registered-token'],['user_profile','{"id":1}']])
  const localStorage={getItem:key=>values.get(key)??null,removeItem:key=>values.delete(key)}
  const window={location:{href:'/guest/orders'}}
  const calls=[]
  const fetch=async(url,opts)=>{
    calls.push({url,method:opts.method,authorization:new Headers(opts.headers).get('authorization'),body:opts.body})
    return new Response('{"status_code":401,"msg":"fixture denial"}',{status:401})
  }
  const source=readFileSync(new URL('../src/api/client.ts',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/import\.meta\.env\.VITE_API_BASE_URL/g,"''")
    .replace(/export (interface|const)/g,'$1').replace(/^export \{.*\}$/gm,'').replace(/^export default api$/gm,'')
  const clients=new Function('i18n','fetch','localStorage','window','console',stripTypeScriptTypes(source)+'\nreturn {api,userApi}')(
    {global:{t:key=>key,locale:'zh-CN'}},fetch,localStorage,window,{error(){}})
  const orderSource=readFileSync(new URL('../src/api/order.ts',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/^export const /gm,'const ')
  const orders=new Function('api','userApi',stripTypeScriptTypes(orderSource)+'\nreturn {userOrderAPI,guestOrderAPI,paymentAPI}')(clients.api,clients.userApi)
  return {...orders,localStorage,window,calls}
}

test('guest order and payment denial must not use or revoke registered buyer session',async()=>{
  const f=fixture(),proof={email:'guest@example.invalid',query_password:'synthetic-proof'}
  const actions=[
    ()=>f.guestOrderAPI.preview(proof),()=>f.guestOrderAPI.create(proof),()=>f.guestOrderAPI.createAndPay(proof),
    ()=>f.guestOrderAPI.list(proof),()=>f.guestOrderAPI.detail('guest-order',proof),
    ()=>f.guestOrderAPI.downloadFulfillment('guest-order',proof),()=>f.guestOrderAPI.createPayment(proof),
    ()=>f.guestOrderAPI.capturePayment(2,proof),()=>f.guestOrderAPI.latestPayment(proof),
  ]
  for(const action of actions){
    await assert.rejects(action)
    assert.equal(f.localStorage.getItem('user_token'),'synthetic-registered-token')
    assert.equal(f.localStorage.getItem('user_profile'),'{"id":1}')
    assert.equal(f.window.location.href,'/guest/orders')
  }
  assert.equal(f.calls.length,9)
  assert.ok(f.calls.every(call=>call.authorization===null&&call.url.includes('/guest/')))
  assert.ok(f.calls.some(call=>call.body?.includes('synthetic-proof')))
  assert.ok(f.calls.some(call=>call.url.includes('query_password=synthetic-proof')))
})

test('registered order denial still uses and revokes the matching registered session',async()=>{
  const f=fixture()
  await assert.rejects(f.userOrderAPI.list())
  assert.equal(f.calls[0].authorization,'Bearer synthetic-registered-token')
  assert.equal(f.localStorage.getItem('user_token'),null)
  assert.equal(f.window.location.href,'/auth/login')
})
