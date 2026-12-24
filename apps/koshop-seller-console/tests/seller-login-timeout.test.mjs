import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readJsonWithTimeout } from '../server/upstream-request.mjs'
import { mapDujiaoResponseStatus, mapUpstreamHttpStatus, safeUpstreamErrorMessage } from '../server/upstream-status.mjs'

test('seller login preserves response-body timeout failures', () => {
  const source = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  assert.match(source, /const data=await readJsonWithTimeout\(r,null,upstreamResponseMaxBytes\)/)
  assert.doesNotMatch(source, /const data=await r\.json\(\)\.catch\(\(\)=>\(\{\}\)\)/)
})

test('actual seller login helper accepts explicit success only, keeps challenge and timeout boundaries', async () => {
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=source.indexOf('async function adminLogin('), end=source.indexOf('\nasync function auth(',start)
  const helpers=source.slice(source.indexOf('const tokenFrom='),source.indexOf('function mappedLhcOperatorId('))
  const validToken=source.slice(source.indexOf('const validSellerToken='),source.indexOf(';',source.indexOf('const validSellerToken='))+1)
  function run(response) {
    const login=new Function('base','paths','fetchWithTimeout','fetch','readJsonWithTimeout','mapDujiaoResponseStatus','mapUpstreamHttpStatus','safeUpstreamErrorMessage','upstreamResponseMaxBytes',
      helpers+validToken+source.slice(start,end)+';return adminLogin')('http://fixture.test',{login:'/login'},async()=>response,null,readJsonWithTimeout,mapDujiaoResponseStatus,mapUpstreamHttpStatus,safeUpstreamErrorMessage,1024)
    return login('fixture','synthetic')
  }
  const valid=await run(new Response('{"status_code":0,"data":{"token":"fixture-token"}}'))
  assert.equal(valid,'fixture-token')
  await assert.rejects(run(new Response(JSON.stringify({status_code:0,data:{token:'fixture-token',fixture:'x'.repeat(2048)}}))),e=>e.status===502&&e.code==='UPSTREAM_RESPONSE_TOO_LARGE')
  for(const raw of ['{"data":{"token":"fixture-token"}}','{"status_code":null,"data":{"token":"fixture-token"}}','{"status_code":false,"data":{"token":"fixture-token"}}','{"status_code":0,"token":"fixture-token"}','null','<html>']) {
    await assert.rejects(run(new Response(raw)),e=>e.status===502,raw)
  }
  await assert.rejects(run(new Response('{"status_code":0,"data":{"requires_totp":true}}')),e=>e.status===422)
  await assert.rejects(run(new Response('{"status_code":401,"data":null}')),e=>e.status===401)
  for(const status of [401,403]){
    let cancelled=false
    const stalled=new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{"status_code":'))},cancel(){cancelled=true}})
    await assert.rejects(run(new Response(stalled,{status})),e=>e.status===401)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(cancelled,true,'Confirmed login rejection must discard its unavailable response body')
  }
  await assert.rejects(run(new Response('<html>',{status:503})),e=>e.status===502)
  await assert.rejects(run({status:200,ok:true,json:async()=>{throw Object.assign(new Error('fixture timeout'),{name:'TimeoutError'})}}),e=>e.status===504)
})
