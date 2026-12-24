import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Evaluate the actual session functions in isolation; no network or actual
// authentication records are accessed.
function fixture(initial) {
  const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const functions=source.slice(source.indexOf('const pendingSessionRevocations='),source.indexOf('const secure=req'))
  let value=structuredClone(initial)
  const sessionStore={read:async()=>structuredClone(value),write:async next=>{value=structuredClone(next)}}
  const build=new Function('sessionStore','sessionTtl','cookieName','initial', 'let sessions=initial;\n'+functions+'\nreturn {loadSessions,currentSession,snapshot:()=>sessions}')
  return {...build(sessionStore,3600,'koshop_seller_session',structuredClone(initial)),stored:()=>value}
}
const id='12345678-1234-4234-9234-123456789abc'
const other='22345678-1234-4234-9234-123456789abc'
const now=()=>Math.floor(Date.now()/1000)
const valid=()=>({username:'fixture-seller',dujiaoToken:'fixture-token',expiresAt:now()+3590})
const request=cookie=>({headers:{cookie}})

test('only own validated session records can authenticate; inherited keys cannot',async()=>{
  const f=fixture({[id]:valid()})
  assert.equal(await f.currentSession(request('koshop_seller_session=constructor')),null)
  assert.equal(await f.currentSession(request('koshop_seller_session=__proto__')),null)
  assert.equal((await f.currentSession(request('koshop_seller_session='+id))).session.username,'fixture-seller')
})
test('malformed or ambiguous session cookies fail closed without upsetting valid unrelated-cookie parsing',async()=>{
  const f=fixture({[id]:valid(),[other]:valid()})
  assert.equal(await f.currentSession(request('koshop_seller_session=%GG')),null)
  assert.equal(await f.currentSession(request('koshop_seller_session='+id+'; koshop_seller_session='+other)),null)
  assert.equal((await f.currentSession(request('unrelated=%GG; koshop_seller_session='+id))).id,id)
})
test('unusable persisted session records do not survive load; valid owned records remain',async()=>{
  const f=fixture({[id]:valid(),[other]:{username:'fixture',expiresAt:now()+3590},'legacy-invalid-id':valid()})
  await f.loadSessions()
  assert.deepEqual(Object.keys(f.snapshot()),[id])
  assert.deepEqual(Object.keys(f.stored()),[id])
  assert.equal(await f.currentSession(request('koshop_seller_session='+other)),null)
})
test('expired and malformed session data cannot authenticate even before cleanup',async()=>{
  const f=fixture({[id]:{...valid(),expiresAt:now()-1},[other]:{...valid(),dujiaoToken:' '}})
  assert.equal(await f.currentSession(request('koshop_seller_session='+id)),null)
  assert.equal(await f.currentSession(request('koshop_seller_session='+other)),null)
})
test('normal session refresh remains durable',async()=>{
  const f=fixture({[id]:{...valid(),expiresAt:now()+600}})
  const result=await f.currentSession(request('koshop_seller_session='+id))
  assert.equal(result.session.username,'fixture-seller')
  assert.ok(f.stored()[id].expiresAt>=now()+3500)
})
