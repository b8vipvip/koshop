import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
const from=source.includes('function sellerDispatchAllowed(')?source.indexOf('function sellerDispatchAllowed('):source.indexOf('async function lrequest(')
const end=source.indexOf('await loadSessions();',from)
assert.ok(from>=0&&end>from)
const helperStart=source.indexOf('function isDefinitiveLhcReadDenial(')
const helperEnd=source.indexOf('const quickFile=',helperStart)
assert.ok(helperStart>=0&&helperEnd>helperStart)
function fixture(){
 let current=true,fetchCalls=0,mutations=0,respondBody,respondRead,respondList
 const session={},req={koshopSellerSession:session,koshopLhcOperatorId:7,method:'GET'}
 const json=(_r,status,data,headers)=>({status,data,headers})
 const readTextWithTimeout=()=>new Promise(resolve=>{respondRead=resolve})
 const body=()=>new Promise(resolve=>{respondBody=resolve})
 const quickReplies={
  revision:()=>'"qr-'+'a'.repeat(64)+'"',
  list:()=>new Promise(resolve=>{respondList=resolve}),
  create:async()=>{mutations++;return {id:1}},update:async()=>{mutations++;return {id:1}},
  replace:async()=>{mutations++;return []},remove:async()=>{mutations++}
 }
 const run=new Function('isCurrentSellerSession','lhc','json','fetchWithTimeout','fetch','readTextWithTimeout','upstreamResponseMaxBytes','lhcRequestTimeoutMs','mapUpstreamHttpStatus','safeUpstreamErrorMessage','body','quickReplies','fail','quickRepliesImportMaxBytes','verifyLiveSellerAuthority',
  source.slice(helperStart,helperEnd)+source.slice(from,end)+';return {lrequest,quickRepliesApi}')(
  found=>current&&found===session,{base:'https://fixture.invalid'},json,async()=>{fetchCalls++;return {ok:true,status:200,headers:new Headers()}},null,readTextWithTimeout,1024,1000,x=>x,()=>'',body,quickReplies,(_r,e)=>({status:e.status||502}),7*1024*1024,async()=>{if(!current)throw Object.assign(Error("revoked"),{status:401})}
 )
 return {...run,req,revoke:()=>{current=false},read:()=>respondRead?.('{"ok":true,"items":[{"id":1}]}'),body:()=>respondBody?.({content:'fixture',items:['fixture']}),list:()=>respondList?.([{id:1,content:'fixture'}]),fetchCalls:()=>fetchCalls,mutations:()=>mutations}
}
const url=new URL('https://fixture.invalid/api/koshop-seller/messages/conversations/1/messages')
test('revoked seller cannot dispatch a prepared request to LHC',async()=>{
 const f=fixture();f.revoke()
 const pending=f.lrequest(f.req,{},'/fixture',url,'POST',{content:'fixture'})
 await Promise.resolve()
 f.read()
 const result=await pending
 assert.equal(f.fetchCalls(),0)
 assert.equal(result.status,401)
})
test('revoked seller cannot receive delayed LHC reads; dispatched writes keep their actual result',async()=>{
 for(const method of ['GET','POST']){
  const f=fixture(),request=f.lrequest(f.req,{},'/fixture',url,method)
  await Promise.resolve();await Promise.resolve()
  assert.equal(f.fetchCalls(),1)
  f.revoke();f.read()
  const result=await request
  assert.equal(result.status,method==='GET'?401:200)
  if(method==='GET')assert.equal(result.data?.items,undefined)
 }
})
test('logout during quick reply body read or list wait prevents stale mutation or data return',async()=>{
 const root='https://fixture.invalid/api/koshop-seller/quick-replies'
 for(const [method,path] of [['POST',root],['PUT',root+'/a'],['POST',root+'/import']]){
  const f=fixture();f.req.method=method
  const pending=f.quickRepliesApi(f.req,{},new URL(path))
  f.revoke();f.body()
  const result=await pending
  assert.equal(result.status,401)
  assert.equal(f.mutations(),0)
 }
 for(const path of [root,root+'/export',root+'/import-preview']){
  const f=fixture(),pending=f.quickRepliesApi(f.req,{},new URL(path))
  // Wait for the pre-read live-authority check to settle; revoke during
  // the subsequent local read, not before it begins.
  await Promise.resolve()
  f.revoke();f.list()
  const result=await pending
  assert.equal(result.status,401)
  assert.equal(result.data?.items,undefined)
 }
 const f=fixture();f.req.method='POST'
 const ok=f.quickRepliesApi(f.req,{},new URL(root));f.body()
 const response=await ok
 assert.equal(response.status,201);assert.equal(f.mutations(),1)
 assert.match(response.data.item.revision,/^"qr-[a-f0-9]{64}"$/)
 assert.ok(source.includes('req.koshopSellerSession=sellerSession'))
})
