import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, reactive, ref, watch } from 'vue'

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
    dashboard: async () => response({ opened: true, affiliate_code: 'new' }),
    commissions: async () => response([{ id: 'new' }]),
    withdraws: async () => response([{ id: 'new' }]),
    open: async () => {}, applyWithdraw: async () => {},
    ...overrides,
  }
  const args = {
    userAuthStore, affiliateAPI, localStorage: { getItem: () => userAuthStore.token },
    appStore: { loadConfig, config: { affiliate: { withdraw_channels: ['synthetic'] } } },
    ref, reactive, computed, watch, t: key => key,
    window: { location: { origin: 'https://fixture.invalid' } },
    navigator: { clipboard: { writeText: async () => {} } },
  }
  const f = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {dashboard,commissions,withdraws,loading,panelAlert,withdrawForm,loadDashboard,loadCommissions,loadWithdraws,initialize,openAffiliate,handleApplyWithdraw,invalidate:typeof invalidateAffiliateView==="function"?invalidateAffiliateView:()=>{}}')(...Object.values(args))
  f.dashboard.value = { opened: true, affiliate_code: 'initial' }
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
  const pending = deferred()
  let reads = 0
  const f = fixture({ applyWithdraw: () => pending.promise, dashboard: async () => { reads++; return response({ opened: true }) } })
  const old = f.handleApplyWithdraw()
  f.switchAccount()
  Object.assign(f.withdrawForm, { amount: '2', channel: 'synthetic', account: 'new' })
  pending.resolve()
  await old
  assert.equal(f.withdrawForm.amount, '2')
  assert.equal(f.withdrawForm.account, 'new')
  assert.equal(f.panelAlert.value, null)
  assert.equal(reads, 0)
})
test('withdrawal locks duplicate calls and preserves edited and restored form', async () => {
  const pending = deferred()
  let n = 0
  const f = fixture({ applyWithdraw: () => { n++; return pending.promise } })
  const old = f.handleApplyWithdraw()
  const duplicate = f.handleApplyWithdraw()
  f.withdrawForm.amount = '2'; f.withdrawForm.amount = '1'
  pending.resolve()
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
