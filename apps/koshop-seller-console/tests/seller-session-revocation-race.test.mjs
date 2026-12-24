import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

function deferred() {
  let resolve,reject
  const promise = new Promise((done,fail) => { resolve = done;reject=fail })
  return { promise, resolve,reject }
}
function fixture({ expiresAt = 1030, delayedRefresh = true } = {}) {
  const source = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  const start = source.includes('function isCurrentSellerSession(')
    ? source.indexOf('function isCurrentSellerSession(') : source.indexOf('async function currentSession(')
  const persistenceCode=source.slice(source.indexOf('const pendingSessionRevocations='),source.indexOf('// Session IDs are issued'))
  const sessionCode = source.slice(start, source.indexOf('const secure=', start))
  const authStart = source.indexOf('async function auth(req)')
  const authCode = source.slice(authStart, source.indexOf('async function dujiao(', authStart))
  const sessions = Object.create(null)
  sessions['fixture-id'] = { username:'synthetic', dujiaoToken:'fixture-token', expiresAt }
  const first = deferred()
  const snapshots = []
  const sessionStore = {write: next => {
    snapshots.push(Object.fromEntries(Object.entries(next).map(([k,v])=>[k,{...v}])))
    return delayedRefresh && snapshots.length === 1 ? first.promise : Promise.resolve()
  }}
  const Date = { now: () => 1000 * 1000 }
  const validSellerSession = (s, now) => Boolean(s && s.expiresAt > now)
  const sellerSessionCookie = req => req.id
  const impl = new Function('sessions','Date','sessionTtl','validSellerSession','sellerSessionCookie','sessionStore',
    persistenceCode+sessionCode+authCode+';return { currentSession, auth, expire }')(
    sessions, Date, 1000, validSellerSession, sellerSessionCookie, sessionStore)
  return { ...impl, sessions, snapshots, release: first.resolve, reject:first.reject, req:{id:'fixture-id'} }
}

test('a refresh awaiting persistence cannot authorize after concurrent logout revokes that session', async () => {
  const f=fixture()
  const result=f.auth(f.req)
  assert.equal(f.snapshots.length,1,'Refresh is blocked on first persistence')
  const loggingOut=f.expire(f.req)
  await loggingOut
  assert.equal(Object.hasOwn(f.sessions,'fixture-id'),false)
  f.release()
  await assert.rejects(result, error=>error.status===401)
  assert.equal(f.snapshots.length,2)
  assert.deepEqual(Object.keys(f.snapshots[1]),[])
})

test('logout itself directly revokes without first refreshing a nearly expired session', async () => {
  const f=fixture({delayedRefresh:false})
  await f.expire(f.req)
  assert.deepEqual(f.snapshots,[{}],'Only the revoked state should be persisted')
  assert.equal(await f.currentSession(f.req),null)
})

test('a session revoked before the auth continuation is no longer returned', async () => {
  const f=fixture({expiresAt:1950,delayedRefresh:false})
  const pending=f.auth(f.req)
  delete f.sessions['fixture-id']
  await assert.rejects(pending, error=>error.status===401)
})

test('valid session refresh still persists and returns the current record', async () => {
  const f=fixture({delayedRefresh:false})
  const found=await f.auth(f.req)
  assert.equal(found.session.username,'synthetic')
  assert.equal(found.session.expiresAt,2000)
  assert.equal(f.snapshots.length,1)
})


test('concurrent auth waits for the same durable session refresh instead of accepting optimistic expiry',async()=>{
 const f=fixture(),first=f.auth(f.req),second=f.auth(f.req)
 let settled=false;second.then(()=>{settled=true},()=>{settled=true})
 await new Promise(setImmediate)
 assert.equal(settled,false,'second auth cannot accept an unpersisted refreshed expiry')
 f.release()
 const result=await Promise.all([first,second])
 assert.equal(result.length,2)
 assert.equal(f.snapshots.length,1,'one refresh persists for concurrent readers')
})

test('failed refresh rejects all waiting readers and restores previous expiry before retry',async()=>{
 const f=fixture(),first=f.auth(f.req),second=f.auth(f.req)
 f.reject(new Error('fixture durable failure'))
 const results=await Promise.allSettled([first,second])
 assert.ok(results.every(result=>result.status==='rejected'&&result.reason.status===503))
 assert.equal(f.sessions['fixture-id'].expiresAt,1030)
 assert.equal(f.snapshots.at(-1)['fixture-id'].expiresAt,1030,'corrective save restores previous expiry')
 const retried=await f.auth(f.req)
 assert.equal(retried.session.expiresAt,2000)
})
