import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, reactive, ref, watch } from 'vue'
import { webcrypto } from 'node:crypto'
import { validAffiliateWithdrawScope, canonicalAffiliateWithdrawAmount, readAffiliateWithdrawPendingAtomic, claimAffiliateWithdrawIdentityAtomic, completeAffiliateWithdrawIdentityAtomic, affiliateWithdrawReceiptMatches, affiliateWithdrawAbandonReceiptMatches } from '../src/utils/affiliateWithdrawIdentity.mjs'
import {fixtureAffiliateWithdrawIndexedDB} from './fixture-affiliate-withdraw-indexeddb.mjs'
const fixtureScope='a'.repeat(64)
const fixtureDashboard={opened:true,affiliate_code:'new',available_commission:'100.00',withdraw_request_id_supported:true,withdraw_request_scope_version:2,withdraw_request_storage_version:2,withdraw_request_scope:fixtureScope,withdraw_request_abandon_supported:true}


function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const response = data => ({ data: { data } })
function fixture(overrides = {}, loadConfig = async () => {}) {
  const s = readFileSync(new URL('../src/views/personal/AffiliatePanel.vue', import.meta.url), 'utf8')
  const code = s.slice(s.indexOf('const loading = ref'), s.indexOf('const commissionStatusLabel'))
  const userAuthStore = reactive({ token: 'fixture-a' })
  const affiliateAPI = {
    dashboard: async () => response(fixtureDashboard),
    commissions: async () => response([{ id: 'new' }]),
    withdraws: async () => response([{ id: 'new' }]),
    open: async () => {}, applyWithdraw: async payload => response({id:1,request_id:payload.request_id}), withdrawReceipt: async () => response({withdraw_request_receipt:null}), abandonWithdraw: async id => response({withdraw_request_receipt:{id:0,request_id:id,abandoned:true,status:"abandoned_before_submit"}}),
    ...overrides,
  }
  const memory=new Map(),indexedDB=fixtureAffiliateWithdrawIndexedDB()
  const storage={getItem:k=>k==='user_token'?userAuthStore.token:memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)}
  const args = {
    userAuthStore, affiliateAPI, localStorage:storage,
    validAffiliateWithdrawScope, canonicalAffiliateWithdrawAmount, readAffiliateWithdrawPendingAtomic, claimAffiliateWithdrawIdentityAtomic, completeAffiliateWithdrawIdentityAtomic, affiliateWithdrawReceiptMatches, affiliateWithdrawAbandonReceiptMatches, crypto:webcrypto,
    appStore: { loadConfig, config: { affiliate: { withdraw_channels: ['synthetic'] } } },
    ref, reactive, computed, watch, t: key => key,
    window: { location: { origin: 'https://fixture.invalid' },indexedDB },
    navigator: { clipboard: { writeText: async () => {} } },
  }
  const f = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {dashboard,commissions,withdraws,loading,opening,panelAlert,withdrawForm,loadDashboard,loadCommissions,loadWithdraws,initialize,openAffiliate,handleApplyWithdraw,handleCheckWithdrawReceipt,beginWithdrawAbandon,handleAbandonWithdraw,abandonConfirmationId,pendingWithdrawId,invalidate:typeof invalidateAffiliateView==="function"?invalidateAffiliateView:()=>{}}')(...Object.values(args))
  f.dashboard.value = { ...fixtureDashboard, affiliate_code: 'initial' }
  Object.assign(f.withdrawForm, { amount: '1', channel: 'synthetic', account: 'synthetic' })
  return { ...f, indexedDB, storage, switchAccount: () => { userAuthStore.token = 'fixture-b'; f.invalidate() } }
}
test('late dashboard, commissions and withdrawals cannot replace new account data', async () => {
  const pending = [deferred(), deferred(), deferred()]
  const counts = [0,0,0]
  const oldOrNew = (i, fresh) => ++counts[i] === 1 ? pending[i].promise : Promise.resolve(response(fresh))
  const f = fixture({
    dashboard: () => oldOrNew(0, { opened: true, affiliate_code: 'new' }),
    commissions: () => oldOrNew(1, [{ id: 'new' }]),
    withdraws: () => oldOrNew(2, [{ id: 'new' }]),
  })
  const old = [f.loadDashboard(), f.loadCommissions(), f.loadWithdraws()]
  f.switchAccount()
  await Promise.all([f.loadDashboard(), f.loadCommissions(), f.loadWithdraws()])
  pending[0].resolve(response({ opened: true, affiliate_code: 'old' }))
  pending[1].resolve(response([{ id: 'old' }]))
  pending[2].resolve(response([{ id: 'old' }]))
  await Promise.all(old)
  assert.equal(f.dashboard.value.affiliate_code, 'new')
  assert.equal(f.commissions.value[0].id, 'new')
  assert.equal(f.withdraws.value[0].id, 'new')
})
test('old withdrawal success cannot clear or refresh replacement account form', async () => {
  const pending = deferred(), started=deferred()
  let reads = 0
  const f = fixture({ applyWithdraw: payload => { started.resolve(payload); return pending.promise }, dashboard: async () => { reads++; return response({ opened: true }) } })
  const old = f.handleApplyWithdraw()
  const payload=await started.promise
  f.switchAccount()
  Object.assign(f.withdrawForm, { amount: '2', channel: 'synthetic', account: 'new' })
  pending.resolve(response({id:1,request_id:payload.request_id}))
  await old
  assert.equal(f.withdrawForm.amount, '2')
  assert.equal(f.withdrawForm.account, 'new')
  assert.equal(f.panelAlert.value, null)
  assert.equal(reads, 0)
})
test('withdrawal locks duplicate calls and preserves edited and restored form', async () => {
  const pending = deferred(), started=deferred()
  let n = 0
  const f = fixture({ applyWithdraw: payload => { n++; started.resolve(payload); return pending.promise } })
  const old = f.handleApplyWithdraw()
  const duplicate = f.handleApplyWithdraw()
  const payload=await started.promise
  f.withdrawForm.amount = '2'; f.withdrawForm.amount = '1'
  pending.resolve(response({id:1,request_id:payload.request_id}))
  await Promise.all([old, duplicate])
  assert.equal(n, 1)
  assert.equal(f.withdrawForm.amount, '1')
  assert.equal(f.withdrawForm.account, 'synthetic')
})
test('stale affiliate initialization cannot start reads for another account', async () => {
  const pending = deferred()
  let reads = 0
  const f = fixture({ dashboard: async () => { reads++; return response({ opened: true }) } }, () => pending.promise)
  const old = f.initialize()
  f.switchAccount()
  pending.resolve()
  await old
  assert.equal(reads, 0)
  assert.equal(f.dashboard.value, null)
})
test('opening affiliate account cannot refresh or publish success after switch', async () => {
  const pending = deferred()
  let reads = 0
  const f = fixture({ open: () => pending.promise, dashboard: async () => { reads++; return response({ opened: true }) } })
  f.dashboard.value = { opened: false }
  f.loading.value = false
  const old = f.openAffiliate()
  f.switchAccount()
  pending.resolve()
  await old
  assert.equal(reads, 0)
  assert.equal(f.panelAlert.value, null)
})

test('unknown withdrawal keeps UUID, changed input blocks and exact retry confirms',async()=>{
  const requests=[]
  const f=fixture({applyWithdraw:async payload=>{
    requests.push(payload)
    if(requests.length===1)throw Error('connection lost')
    return response({id:1,request_id:payload.request_id})
  }})
  await f.handleApplyWithdraw()
  assert.equal(requests.length,1)
  assert.equal(f.pendingWithdrawId.value,requests[0].request_id)
  f.withdrawForm.amount='2'
  await f.handleApplyWithdraw()
  assert.equal(requests.length,1)
  assert.equal(f.panelAlert.value.message,'personalCenter.affiliate.withdrawPendingMismatch')
  f.withdrawForm.amount='1.00'
  await f.handleApplyWithdraw()
  assert.equal(requests.length,2)
  assert.equal(requests[0].request_id,requests[1].request_id)
  assert.equal(requests[0].request_storage_version,2)
  assert.equal(requests[0].request_scope,fixtureScope)
  assert.equal(f.pendingWithdrawId.value,'')
  assert.equal(f.withdrawForm.amount,'')
})
test('receipt lookup resolves only matching committed identity without submitting again',async()=>{
  let payload,reads=0
  const f=fixture({applyWithdraw:async p=>{payload=p;throw Error('lost')},withdrawReceipt:async requestId=>{
    reads++;assert.equal(requestId,payload.request_id)
    return response({withdraw_request_receipt:reads===1?null:{id:4,request_id:requestId}})
  }})
  await f.handleApplyWithdraw()
  await f.handleCheckWithdrawReceipt()
  assert.equal(f.pendingWithdrawId.value,payload.request_id)
  await f.handleCheckWithdrawReceipt()
  assert.equal(f.pendingWithdrawId.value,'')
  assert.equal(reads,2)
})
test('old backend cannot silently accept an unprotected withdrawal',async()=>{
  let sent=0
  const f=fixture({applyWithdraw:async()=>{sent++}})
  f.dashboard.value={opened:true}
  await f.handleApplyWithdraw()
  assert.equal(sent,0)
  assert.equal(f.panelAlert.value.message,'personalCenter.affiliate.withdrawIdentityUnavailable')
  f.dashboard.value={...fixtureDashboard,withdraw_request_storage_version:undefined}
  await f.handleApplyWithdraw()
  assert.equal(sent,0,'scope capability without storage gate cannot create a financial request')
})

test('new excessive or unavailable amount never reserves an identity; pending replay keeps original',async()=>{
  let sent=0
  const f=fixture({applyWithdraw:async()=>{sent++;throw Error('lost')}})
  f.dashboard.value={...fixtureDashboard,available_commission:'0.50'}
  await f.handleApplyWithdraw()
  assert.equal(sent,0)
  assert.equal(f.pendingWithdrawId.value,'')
  f.dashboard.value={...fixtureDashboard,available_commission:'2.00'}
  await f.handleApplyWithdraw()
  assert.equal(sent,1)
  assert.ok(f.pendingWithdrawId.value)
  f.dashboard.value={...fixtureDashboard,available_commission:'0.00'}
  await f.handleApplyWithdraw()
  assert.equal(sent,2)
})

test('account replacement may open immediately and stale completion cannot unlock the replacement',async()=>{
  const old=deferred(),next=deferred()
  let calls=0
  const f=fixture({open:()=>++calls===1?old.promise:next.promise})
  f.dashboard.value={opened:false};f.loading.value=false
  const first=f.openAffiliate()
  assert.equal(calls,1)
  f.switchAccount()
  f.dashboard.value={opened:false};f.loading.value=false
  const second=f.openAffiliate()
  assert.equal(calls,2,'replacement account must not wait on old network call')
  old.resolve();await first
  assert.equal(f.opening.value,true,'old completion must not clear new action owner')
  await f.openAffiliate()
  assert.equal(calls,2,'same-account duplicate open must remain blocked')
  next.resolve();await second
  assert.equal(f.opening.value,false)
})

test('account switch while authoritative transaction is queued does not reserve a never-submitted old withdrawal',async()=>{
  let sent=0
  const f=fixture({applyWithdraw:async()=>{sent++;throw Error('must not send')}})
  const release=f.indexedDB.hold(),before=f.indexedDB.transactions
  const old=f.handleApplyWithdraw()
  for(let i=0;i<40&&f.indexedDB.transactions===before;i++)await Promise.resolve()
  assert.ok(f.indexedDB.transactions>before,'actual readwrite transaction queued')
  f.switchAccount()
  release()
  await old
  assert.equal(sent,0)
  assert.equal(await readAffiliateWithdrawPendingAtomic(f.storage,fixtureScope,{indexedDB:f.indexedDB}),null,'canceled local intent must not strand obsolete pending identity')
})


const abandonedProof=id=>({id:0,request_id:id,abandoned:true,status:'abandoned_before_submit'})
test('explicit two-step abandon clears only exact durable proof; new request requires another submit',async()=>{
  let sent=0,abandoned=0,first
  const f=fixture({applyWithdraw:async p=>{sent++;if(sent===1){first=p.request_id;throw Error('lost')}return response({id:2,request_id:p.request_id})},abandonWithdraw:async id=>{abandoned++;assert.equal(id,first);return response({withdraw_request_receipt:abandonedProof(id)})}})
  await f.handleApplyWithdraw()
  await f.handleAbandonWithdraw()
  assert.equal(abandoned,0,'no implicit approval')
  await f.beginWithdrawAbandon()
  assert.equal(f.abandonConfirmationId.value,first)
  assert.equal(abandoned,0)
  await f.handleAbandonWithdraw()
  assert.equal(abandoned,1)
  assert.equal(sent,1,'abandon cannot create any new withdrawal')
  assert.equal(f.pendingWithdrawId.value,'')
  assert.equal(f.panelAlert.value.message,'personalCenter.affiliate.withdrawAbandonDone')
  f.withdrawForm.amount='2'
  await f.handleApplyWithdraw()
  assert.equal(sent,2)
})

test('ambiguous abandonment retains identity; exact read-only fence proof can resolve lost response',async()=>{
  let id,abandoned=0
  const f=fixture({applyWithdraw:async p=>{id=p.request_id;throw Error('lost')},
    abandonWithdraw:async()=>{abandoned++;return response({withdraw_request_receipt:{...abandonedProof(id),request_id:'different'}})},
    withdrawReceipt:async()=>response({withdraw_request_receipt:abandonedProof(id)})})
  await f.handleApplyWithdraw()
  await f.beginWithdrawAbandon();await f.handleAbandonWithdraw()
  assert.equal(abandoned,1)
  assert.equal(f.pendingWithdrawId.value,id)
  await f.handleCheckWithdrawReceipt()
  assert.equal(f.pendingWithdrawId.value,'')
  assert.equal(f.panelAlert.value.message,'personalCenter.affiliate.withdrawAbandonDone')
})

test('old backend cannot abandon and an existing accepted withdrawal is not reported as canceled',async()=>{
  let id,calls=0
  const f=fixture({applyWithdraw:async p=>{id=p.request_id;throw Error('lost')},
    abandonWithdraw:async()=>{calls++;return response({withdraw_request_receipt:{id:99,request_id:id,status:'pending_review'}})}})
  await f.handleApplyWithdraw()
  f.dashboard.value={...fixtureDashboard,withdraw_request_abandon_supported:false}
  await f.beginWithdrawAbandon();await f.handleAbandonWithdraw()
  assert.equal(calls,0)
  assert.equal(f.pendingWithdrawId.value,id)
  f.dashboard.value=fixtureDashboard
  await f.beginWithdrawAbandon();await f.handleAbandonWithdraw()
  assert.equal(calls,1)
  assert.equal(f.pendingWithdrawId.value,'')
  assert.equal(f.panelAlert.value.message,'personalCenter.affiliate.withdrawAbandonAlreadySubmitted')
})

test('new pending identity installed while old abandon is in flight survives its exact response',async()=>{
  const pending=deferred(),started=deferred()
  let id
  const f=fixture({applyWithdraw:async p=>{id=p.request_id;throw Error('lost')},
    abandonWithdraw:requestId=>{started.resolve(requestId);return pending.promise}})
  await f.handleApplyWithdraw()
  await f.beginWithdrawAbandon();const old=f.handleAbandonWithdraw()
  await started.promise
  // Another tab confirmed the original and intentionally reserved a new ID.
  await completeAffiliateWithdrawIdentityAtomic(f.storage,fixtureScope,id,{indexedDB:f.indexedDB})
  const newer=await claimAffiliateWithdrawIdentityAtomic(f.storage,webcrypto,fixtureScope,{amount:'2',channel:'synthetic',account:'fixture'},{indexedDB:f.indexedDB})
  pending.resolve(response({withdraw_request_receipt:abandonedProof(id)}));await old
  assert.equal(f.pendingWithdrawId.value,newer.requestId)
  assert.equal((await readAffiliateWithdrawPendingAtomic(f.storage,fixtureScope,{indexedDB:f.indexedDB})).requestId,newer.requestId)
  assert.notEqual(f.panelAlert.value?.message,'personalCenter.affiliate.withdrawAbandonDone')
})


test('form edit while authoritative withdrawal read is queued cancels the captured undispatched action',async()=>{
 const f=fixture({applyWithdraw:async()=>assert.fail('must not submit changed form')})
 const release=f.indexedDB.hold(),before=f.indexedDB.transactions
 const old=f.handleApplyWithdraw()
 for(let i=0;i<40&&f.indexedDB.transactions===before;i++)await Promise.resolve()
 assert.ok(f.indexedDB.transactions>before)
 f.withdrawForm.amount='2';release();await old
 assert.equal(await readAffiliateWithdrawPendingAtomic(f.storage,fixtureScope,{indexedDB:f.indexedDB}),null)
 assert.equal(f.withdrawForm.amount,'2')
})


test('stale displayed retry after another tab completed it cannot create a replacement withdrawal',async()=>{
 let sent=0,id
 const f=fixture({applyWithdraw:async p=>{sent++;id=p.request_id;throw Error('lost')}})
 await f.handleApplyWithdraw()
 assert.equal(f.pendingWithdrawId.value,id)
 await completeAffiliateWithdrawIdentityAtomic(f.storage,fixtureScope,id,{indexedDB:f.indexedDB})
 await f.handleApplyWithdraw()
 assert.equal(sent,1,'A retry click from stale displayed prior ID cannot allocate a replacement')
 assert.equal(f.pendingWithdrawId.value,'')
 assert.equal(await readAffiliateWithdrawPendingAtomic(f.storage,fixtureScope,{indexedDB:f.indexedDB}),null)
})
test('stale empty view and old abandon confirmation never act on a different newly reserved ID',async()=>{
 let sent=0,abandoned=0
 const f=fixture({applyWithdraw:async()=>{sent++;throw Error('lost')},abandonWithdraw:async()=>{abandoned++;throw Error('must not abandon')}})
 const payload={amount:'1',channel:'synthetic',account:'synthetic'}
 const original=await claimAffiliateWithdrawIdentityAtomic(f.storage,webcrypto,fixtureScope,payload,{indexedDB:f.indexedDB})
 await f.handleApplyWithdraw()
 assert.equal(sent,0)
 assert.equal(f.pendingWithdrawId.value,original.requestId)
 await completeAffiliateWithdrawIdentityAtomic(f.storage,fixtureScope,original.requestId,{indexedDB:f.indexedDB})
 const replacement=await claimAffiliateWithdrawIdentityAtomic(f.storage,webcrypto,fixtureScope,payload,{indexedDB:f.indexedDB})
 await f.beginWithdrawAbandon()
 assert.equal(f.pendingWithdrawId.value,replacement.requestId)
 assert.equal(f.abandonConfirmationId.value,'','Changed displayed identity needs another explicit decision')
 await f.handleAbandonWithdraw()
 assert.equal(abandoned,0)
})
