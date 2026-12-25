import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readJsonWithTimeout } from '../server/upstream-request.mjs'
import { mapUpstreamHttpStatus, safeUpstreamErrorMessage } from '../server/upstream-status.mjs'

const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
const start=source.indexOf('async function getChatContext')
const end=source.indexOf('async function lrequest',start)
assert.ok(start>=0&&end>start)
const helperStart=source.indexOf('function isDefinitiveLhcReadDenial(')
const helperEnd=source.indexOf('const quickFile=',helperStart)
assert.ok(helperStart>=0&&helperEnd>helperStart)
const component=source.slice(helperStart,helperEnd)+source.slice(start,end)

function getContext(response){
  const lhc={base:'https://example.invalid',token:'fixture-only'}
  const fetchWithTimeout=async()=>response
  const get=new Function('lhc','fetchWithTimeout','fetch','lhcRequestTimeoutMs','mapUpstreamHttpStatus','safeUpstreamErrorMessage','readJsonWithTimeout','upstreamResponseMaxBytes','isCurrentSellerSession','dujiao','paths',component+'\nreturn getChatContext')(
    lhc,fetchWithTimeout,()=>{throw new Error('No real network')},1000,mapUpstreamHttpStatus,safeUpstreamErrorMessage,readJsonWithTimeout,1024,()=>true,async()=>({data:{admin_id:"1",username:"fixture"}}),{sessionAuthority:"fixture"})
  return get({method:'GET',koshopLhcOperatorId:1,koshopSellerSession:{session:{username:"fixture"}}},'7')
}
const response=(status,data)=>({ok:status>=200&&status<300,status,json:async()=>data})

test('LHC context preserves denied access and uses safe status messages',async()=>{
  await assert.rejects(getContext(response(403,{ok:false,message:'private fixture upstream detail'})),e=>e.status===403&&e.message==='无权执行此操作')
})
test('LHC context rejects logical failure and missing or malformed context instead of empty success',async()=>{
  for(const data of [{ok:false},{ok:true},{conversation:{}},{conversation:{id:7,context:'invalid'}}]){
    await assert.rejects(getContext(response(200,data)),e=>e.status===502)
  }
})
test('normal context including legitimate empty context remains readable',async()=>{
  assert.deepEqual(await getContext(response(200,{ok:true,conversation:{id:7,context:{koshop_user_id:'fixture'}}})),{koshop_user_id:'fixture'})
  assert.deepEqual(await getContext(response(200,{ok:true,conversation:{id:7,context:[]}})),[])
  assert.deepEqual(await getContext(response(200,{ok:true,conversation:{id:7,context:{}}})),{})
})
test('a stalled response body is not misclassified as malformed JSON',async()=>{
  const err=Object.assign(new Error('fixture timeout'),{name:'TimeoutError'})
  await assert.rejects(getContext({ok:true,status:200,json:async()=>{throw err}}),e=>e.status===504&&e.code==='UPSTREAM_TIMEOUT')
})

test('conversation context must confirm exact native ID and success before order scope is usable',async()=>{
 for(const data of [{ok:true,conversation:{id:8,context:{koshop_user_id:'42'}}},{ok:true,conversation:{context:{}}},{conversation:{id:7,context:{}}},{ok:true,conversation:{id:'07',context:{}}}]){
  await assert.rejects(getContext(response(200,data)),e=>e.status===502)
 }
})
