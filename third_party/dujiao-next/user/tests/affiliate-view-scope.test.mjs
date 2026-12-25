import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, reactive, ref, watch } from 'vue'
import { webcrypto } from 'node:crypto'
import { validAffiliateWithdrawScope, canonicalAffiliateWithdrawAmount, readAffiliateWithdrawPending, claimAffiliateWithdrawIdentity, completeAffiliateWithdrawIdentity, affiliateWithdrawReceiptMatches } from '../src/utils/affiliateWithdrawIdentity.mjs'
const fixtureScope='a'.repeat(64)
const fixtureDashboard={opened:true,affiliate_code:'new',available_commission:'100.00',withdraw_request_id_supported:true,withdraw_request_scope_version:2,withdraw_request_scope:fixtureScope}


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
    open: async () => {}, applyWithdraw: async payload => response({id:1,request_id:payload.request_id}), withdrawReceipt: async () => response({withdraw_request_receipt:null}),
    ...overrides,
  }
  const memory=new Map(),queues=new Map()
  const storage={getItem:k=>k==='user_token'?userAuthStore.token:memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)}
  const locks={request:async(k,fn)=>{const prior=queues.get(k)||Promise.resolve();let release;const held=new Promise(r=>release=r);queues.set(k,prior.then(()=>held));await prior;try{return await fn()}finally{release()}}}
  const args = {
    userAuthStore, affiliateAPI, localStorage:storage,
    validAffiliateWithdrawScope, canonicalAffiliateWithdrawAmount, readAffiliateWithdrawPending, claimAffiliateWithdrawIdentity, completeAffiliateWithdrawIdentity, affiliateWithdrawReceiptMatches, crypto:webcrypto,
    appStore: { loadConfig, config: { affiliate: { withdraw_channels: ['synthetic'] } } },
    ref, reactive, computed, watch, t: key => key,
    window: { location: { origin: 'https://fixture.invalid' } },
    navigator: { clipboard: { writeText: async () => {} }, locks },
  }
  const f = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {dashboard,commissions,withdraws,loading,panelAlert,withdrawForm,loadDashboard,loadCommissions,loadWithdraws,initialize,openAffiliate,handleApplyWithdraw,handleCheckWithdrawReceipt,pendingWithdrawId,invalidate:typeof invalidateAffiliateView==="function"?invalidateAffiliateView:()=>{}}')(...Object.values(args))
  f.dashboard.value = { ...fixtureDashboard, affiliate_code: 'initial' }
  Object.assign(f.withdrawForm, { amount: '1', channel: 'synthetic', account: 'synthetic' })
  return { ...f, switchAccount: () => { userAuthStore.token = 'fixture-b'; f.invalidate() } }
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
