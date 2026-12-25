import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'

const CODE_KEY='dj_affiliate_attribution',VISITOR_KEY='dj_affiliate_visitor_key'
const UUID='7f16f8a3-0c35-4d05-a3fc-bb39418710d1'
function fixture({storageMode='normal',now=1000,referrer='https://example.invalid/private/path?token=fixture-referrer-secret#fragment',seed={},cryptoApi={randomUUID:()=>UUID}}={}){
 const memory=new Map(Object.entries(seed));const calls=[]
 const storage={
  getItem(key){if(storageMode==='throw')throw Error('blocked storage');return memory.get(key)??null},
  setItem(key,value){if(storageMode==='throw')throw Error('blocked storage');if(storageMode!=='ignore-write')memory.set(key,value)},
  removeItem(key){if(storageMode==='throw')throw Error('blocked storage');if(storageMode!=='ignore-remove')memory.delete(key)}
 }
 const source=readFileSync(new URL('../src/utils/affiliate.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/export const /g,'const ')
 const scope={window:{},document:{referrer},localStorage:storage,crypto:cryptoApi,navigator:{},affiliateAPI:{trackClick:async payload=>{calls.push(payload)}},useAppStore:()=>({getServerTime:()=>now})}
 const api=new Function(...Object.keys(scope),stripTypeScriptTypes(source)+'\nreturn {getAffiliateCode,getAffiliateVisitorKey,clearAffiliateCode,captureAffiliateFromRoute,getAffiliateAttributionSnapshot:typeof getAffiliateAttributionSnapshot==="function"?getAffiliateAttributionSnapshot:undefined}')(...Object.values(scope))
 return {...api,memory,calls,storage}
}
const route={query:{aff:'ABCD1234'},path:'/me/orders/order-fixture-secret',fullPath:'/me/orders/order-fixture-secret?token=fixture-query-secret#fragment',matched:[{path:'/me/orders/:orderNo'}]}
test('disabled storage never breaks checkout or route capture',async()=>{
 const f=fixture({storageMode:'throw'})
 assert.doesNotThrow(()=>assert.equal(f.getAffiliateCode(),''))
 assert.doesNotThrow(()=>assert.equal(f.getAffiliateVisitorKey(),''))
 await assert.doesNotReject(f.captureAffiliateFromRoute(route))
 assert.equal(f.calls.length,0)
})
test('unreferred checkout never allocates a tracking identity',()=>{
 const f=fixture()
 assert.equal(f.getAffiliateVisitorKey(),'')
 assert.equal(f.memory.has(VISITOR_KEY),false)
})
test('new referral uses secure stable ID and bounded route/referrer metadata, not dynamic secrets',async()=>{
 const f=fixture()
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.calls.length,1)
 assert.equal(f.getAffiliateCode(),'ABCD1234')
 assert.equal(f.getAffiliateVisitorKey(),UUID)
 assert.equal(f.calls[0].visitor_key,UUID)
 assert.equal(f.calls[0].landing_path,'/me/orders/:orderNo')
 assert.equal(f.calls[0].referrer,'https://example.invalid')
 assert.equal(JSON.stringify(f.calls).includes('fixture-secret'),false)
 assert.equal(JSON.stringify(f.calls).includes('fixture-query-secret'),false)
 assert.equal(JSON.stringify(f.calls).includes('fixture-referrer-secret'),false)
})
test('expired stored attribution clears obsolete tracking ID and a fresh referral rotates it',async()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:900}),[VISITOR_KEY]:'legacy-fixture'}})
 assert.equal(f.getAffiliateCode(),'')
 assert.equal(f.getAffiliateVisitorKey(),'')
 assert.equal(f.memory.has(VISITOR_KEY),false)
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.getAffiliateVisitorKey(),UUID)
})
test('uncommitted local identity is never published as a tracking click',async()=>{
 const f=fixture({storageMode:'ignore-write'})
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.calls.length,0)
 assert.equal(f.getAffiliateCode(),'')
 assert.equal(f.getAffiliateVisitorKey(),'')
})
test('valid active legacy visitor is preserved for attribution continuity',async()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:2000}),[VISITOR_KEY]:'legacy-fixture'}})
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.getAffiliateVisitorKey(),'legacy-fixture')
 assert.equal(f.calls[0].visitor_key,'legacy-fixture')
})

test('legacy ID still sends only route template and referrer origin, never URL secrets',async()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:2000}),[VISITOR_KEY]:'legacy-fixture'}})
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.calls[0].landing_path,'/me/orders/:orderNo')
 assert.equal(f.calls[0].referrer,'https://example.invalid')
 assert.equal(JSON.stringify(f.calls).includes('secret'),false)
})


test('secure random byte fallback and malformed visitor replacement do not use Math.random',async()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:2000}),[VISITOR_KEY]:'x'.repeat(129)},cryptoApi:{getRandomValues:bytes=>bytes.fill(0xab)}})
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.getAffiliateVisitorKey(),'ab'.repeat(16))
 assert.equal(f.calls[0].visitor_key,'ab'.repeat(16))
 const g=fixture({cryptoApi:null})
 await assert.doesNotReject(g.captureAffiliateFromRoute(route))
 assert.equal(g.calls.length,0)
 assert.equal(g.getAffiliateVisitorKey(),'')
 assert.equal(g.getAffiliateCode(),'ABCD1234')
})
test('unavailable server clock does not discard previous stored attribution or publish telemetry',async()=>{
 const existing=JSON.stringify({code:'ABCD1234',expires_at:2000})
 const f=fixture({now:NaN,seed:{[CODE_KEY]:existing,[VISITOR_KEY]:'legacy-fixture'}})
 assert.equal(f.getAffiliateCode(),'')
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.calls.length,0)
 assert.equal(f.memory.get(CODE_KEY),existing)
 assert.equal(f.memory.get(VISITOR_KEY),'legacy-fixture')
})


test('failed new referral write never falls back to an older promoter',async()=>{
 const old=JSON.stringify({code:'OLDREF12',expires_at:2000})
 const f=fixture({storageMode:'ignore-write',seed:{[CODE_KEY]:old,[VISITOR_KEY]:'old-visitor'}})
 assert.equal(f.getAffiliateCode(),'OLDREF12')
 await f.captureAffiliateFromRoute(route)
 assert.equal(f.memory.get(CODE_KEY),old,'old stored record is not proof of new intent')
 assert.equal(f.getAffiliateCode(),'')
 assert.equal(f.getAffiliateVisitorKey(),'')
 assert.equal(f.calls.length,0)
})
test('an explicit clear suppresses stale attribution even when removal is ignored',()=>{
 const f=fixture({storageMode:'ignore-remove',seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:2000}),[VISITOR_KEY]:'legacy-fixture'}})
 f.clearAffiliateCode()
 assert.equal(f.memory.has(CODE_KEY),true)
 assert.equal(f.getAffiliateCode(),'')
 assert.equal(f.getAffiliateVisitorKey(),'')
})
test('a corrupt far-future expiration is not a permanent tracking authorization',()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:1e15}),[VISITOR_KEY]:'legacy-fixture'}})
 assert.equal(f.getAffiliateCode(),'')
 assert.equal(f.getAffiliateVisitorKey(),'')
})


test('one checkout snapshot cannot pair a code from one tab with the visitor of another',()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:2000}),[VISITOR_KEY]:'visitor-a'}})
 const get=f.storage.getItem
 let switched=false
 f.storage.getItem=key=>{
   const value=get(key)
   if(key===CODE_KEY&&!switched){
     switched=true
     f.memory.set(CODE_KEY,JSON.stringify({code:'OTHER123',expires_at:3000}))
     f.memory.set(VISITOR_KEY,'visitor-b')
   }
   return value
 }
 const snapshot=f.getAffiliateAttributionSnapshot?.()??{code:f.getAffiliateCode(),visitorKey:f.getAffiliateVisitorKey()}
 assert.deepEqual(snapshot,{code:'',visitorKey:''})
 assert.deepEqual(f.getAffiliateAttributionSnapshot?.(),{code:'OTHER123',visitorKey:'visitor-b'})
})

test('stable referral snapshot returns the exact active pair',()=>{
 const f=fixture({seed:{[CODE_KEY]:JSON.stringify({code:'ABCD1234',expires_at:2000}),[VISITOR_KEY]:'visitor-a'}})
 assert.deepEqual(f.getAffiliateAttributionSnapshot?.(),{code:'ABCD1234',visitorKey:'visitor-a'})
})
