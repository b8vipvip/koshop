import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { ref, reactive, computed, watch } from 'vue'

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const rows = (id, page = 1) => ({ data: { data: [{ order_no: id }], pagination: { page, page_size: 20, total: 60, total_page: 3 } } })
const stats = id => ({ data: { data: { by_status: { [id]: 1 } } } })
const debounceAsync = fn => Object.assign(fn, { cancel() {} })
const t = key => key
function guestFixture(overrides = {}, saved = null) {
  const source = readFileSync(new URL('../src/views/GuestOrders.vue', import.meta.url), 'utf8')
  const code = source.slice(source.indexOf('const savedAuth ='), source.indexOf('const statusLabel'))
    .replace('const { t } = useI18n()', '')
  const localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value }, removeItem: () => { saved = null } }
  const api = { list: async () => rows('new'), ...overrides }
  const args = { ref, computed, debounceAsync, guestOrderAPI: api, localStorage, t }
  const f = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {savedAuth,email,orderPassword,orderNo,orders,pagination,error,loading,loadSavedAuth,clearSaved,loadOrders,handleSearch,reset:typeof resetResults==="function"?resetResults:()=>{}}')(...Object.values(args))
  f.email.value = 'fixture@example.invalid'; f.orderPassword.value = 'fixture'
  return f
}
function registeredFixture(overrides = {}) {
  const source = readFileSync(new URL('../src/views/personal/OrdersPanel.vue', import.meta.url), 'utf8')
  const start = source.indexOf('const activeTab =')
  const end = source.indexOf('const rechargeStatusText', start)
  const prefix = source.includes('let accountEpoch =') ? 'let panelDisposed=false;let accountEpoch=0;' : ''
  const code = prefix + source.slice(start, end)
  const auth = reactive({ token: 'a' })
  const args = { ref, reactive, computed, t, debounceAsync, orderStatusLabel: t, orderStatusClass: t,
    userAuthStore: auth, localStorage: { getItem: () => auth.token },
    userOrderAPI: { list: async () => rows('new'), stats: async () => stats('new'), ...overrides.product },
    walletAPI: { rechargeOrders: async () => rows('new'), rechargeStats: async () => stats('new'), ...overrides.recharge } }
  return new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {orders,orderStats,orderLoading,orderFilters,orderPagination,rechargeOrders,rechargeStats,rechargeFilters,rechargePagination,loadOrders,loadRechargeOrders,invalidateOrder:typeof invalidateOrderList==="function"?invalidateOrderList:()=>{},invalidateRecharge:typeof invalidateRechargeList==="function"?invalidateRechargeList:()=>{},auth:userAuthStore,switchAccount:()=>{userAuthStore.token="b";if(typeof invalidateOrderList==="function"){accountEpoch++;invalidateOrderList();invalidateRechargeList()}}}')(...Object.values(args))
}
test('guest clear saved proof while list is in flight cannot resurrect private rows', async () => {
  const pending = deferred()
  const f = guestFixture({ list: () => pending.promise })
  const old = f.loadOrders(1)
  f.clearSaved()
  pending.resolve(rows('old'))
  await old
  assert.deepEqual(f.orders.value, [])
  assert.equal(f.pagination.value.total, 0)
})
test('guest changed proof then returned to same input rejects old response and error', async () => {
  const pending = deferred()
  let n = 0
  const f = guestFixture({ list: () => ++n === 1 ? pending.promise : Promise.resolve(rows('new', 2)) })
  const old = f.loadOrders(1)
  f.orderPassword.value = 'changed'; f.reset()
  f.orderPassword.value = 'fixture'; f.reset()
  await f.loadOrders(2)
  pending.reject(new Error('old failure'))
  await old
  assert.equal(f.orders.value[0].order_no, 'new')
  assert.equal(f.pagination.value.page, 2)
  assert.equal(f.error.value, '')
})
test('guest malformed saved proof does not crash loading or create authenticated proof', () => {
  const f = guestFixture({}, '{')
  assert.doesNotThrow(() => f.loadSavedAuth())
  assert.equal(f.email.value, '')
  assert.equal(f.orderPassword.value, '')
})
test('guest latest page wins when an earlier request completes last', async () => {
  const pending = deferred()
  const f = guestFixture({ list: params => params.page === 1 ? pending.promise : Promise.resolve(rows('new', 2)) })
  const old = f.loadOrders(1)
  await f.loadOrders(2)
  pending.resolve(rows('old'))
  await old
  assert.equal(f.pagination.value.page, 2)
  assert.equal(f.orders.value[0].order_no, 'new')
})
for (const type of ['product', 'recharge']) {
  const product = type === 'product'
  const load = product ? 'loadOrders' : 'loadRechargeOrders'
  const rowField = product ? 'orders' : 'rechargeOrders'
  const statField = product ? 'orderStats' : 'rechargeStats'
  const filterField = product ? 'orderFilters' : 'rechargeFilters'
  const keyword = product ? 'orderNo' : 'rechargeNo'
  const listKey = product ? 'list' : 'rechargeOrders'
  const statKey = product ? 'stats' : 'rechargeStats'
  const invalidate = product ? 'invalidateOrder' : 'invalidateRecharge'
  test(type + ': old account rows cannot overwrite new account', async () => {
    const earlier = deferred()
    let n = 0
    const f = registeredFixture({ [type]: { [listKey]: () => ++n === 1 ? earlier.promise : Promise.resolve(rows('new')) } })
    const old = f[load](1)
    f.switchAccount()
    await f[load](1)
    earlier.resolve(rows('old'))
    await old
    assert.equal(f[rowField].value[0].order_no, 'new')
    assert.deepEqual(f[statField].value, { new: 1 })
  })
  test(type + ': old stats cannot overwrite new keyword results even after filter ABA', async () => {
    const earlier = deferred(), started = deferred()
    let n = 0
    const f = registeredFixture({ [type]: { [statKey]: () => { if (++n === 1) { started.resolve(); return earlier.promise }; return Promise.resolve(stats('new')) } } })
    const old = f[load](1)
    await started.promise
    f[filterField][keyword] = 'other'; f[invalidate]()
    f[filterField][keyword] = ''; f[invalidate]()
    await f[load](1)
    earlier.resolve(stats('old'))
    await old
    assert.deepEqual(f[statField].value, { new: 1 })
  })
}
