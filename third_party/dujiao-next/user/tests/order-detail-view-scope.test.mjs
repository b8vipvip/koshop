import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, ref, reactive } from 'vue'

function deferred() {
  let resolve
  const promise = new Promise(yes => { resolve = yes })
  return { promise, resolve }
}
const receipt = (order_no, extra = {}) => ({ data: { data: { order_no, status: 'pending_payment', ...extra } } })
function fixture(guest, overrides = {}) {
  const file = guest ? 'GuestOrderDetail.vue' : 'OrderDetail.vue'
  const source = readFileSync(new URL('../src/views/' + file, import.meta.url), 'utf8')
  const start = source.indexOf('const loading = ref')
  const end = source.indexOf('const statusLabel', start)
  assert.ok(start >= 0 && end > start)
  const code = source.slice(start, end)
  const calls = { cancels: [], downloads: [], clicks: [], revoked: [] }
  const route = reactive({ params: { order_no: 'A' } })
  const userAuthStore = reactive({ token: 'fixture-a' })
  const api = {
    detail: async orderNo => receipt(orderNo),
    cancel: async orderNo => { calls.cancels.push(orderNo) },
    downloadFulfillment: async orderNo => { calls.downloads.push(orderNo); return { data: 'synthetic' } },
    ...overrides,
  }
  const args = {
    route, userAuthStore, localStorage: { getItem: () => userAuthStore.token },
    userOrderAPI: api, guestOrderAPI: api, computed, ref,
    showConfirm: async () => true, t: x => x, toast: { error() {} },
    debounceAsync: fn => Object.assign(fn, { cancel() {} }),
    fulfillmentDeliveryLines: () => [], copyText: async () => {},
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: x => calls.revoked.push(x) },
    document: { createElement: () => ({ click() { calls.clicks.push(this.download) } }) },
    Blob: class {}, setTimeout, clearTimeout,
  }
  if (overrides.confirm) args.showConfirm = overrides.confirm
  const view = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {order,loading,loadOrder,handleDownloadFulfillment,handleCopyFulfillment,auth:typeof auth==="undefined"?null:auth,cancelOrder:typeof cancelOrder==="function"?cancelOrder:null,invalidate:typeof invalidateOrderView==="function"?invalidateOrderView:()=>{}}')(...Object.values(args))
  if (guest) view.auth.value = { email: 'fixture@example.invalid', order_password: 'fixture' }
  function switchOrder(no) { route.params.order_no = no; view.invalidate() }
  return { ...view, route, userAuthStore, calls, switchOrder }
}
for (const guest of [false, true]) {
  const label = guest ? 'guest' : 'registered'
  test(label + ': old detail cannot replace newer order or re-open after route ABA', async () => {
    const earlier = deferred()
    let count = 0
    const f = fixture(guest, { detail: no => ++count === 1 ? earlier.promise : Promise.resolve(receipt(no, { fresh: true })) })
    const pending = f.loadOrder()
    f.switchOrder('B')
    await f.loadOrder()
    f.switchOrder('A')
    await f.loadOrder()
    earlier.resolve(receipt('A', { fresh: false }))
    await pending
    assert.equal(f.order.value.fresh, true)
  })
  test(label + ': private download discarded after route changes; current child allowed and unrelated request blocked', async () => {
    const earlier = deferred()
    let count = 0
    const seen = []
    const f = fixture(guest, {
      detail: async no => receipt(no, { children: [{ order_no: no + '-child' }] }),
      downloadFulfillment: no => { seen.push(no); return ++count === 1 ? earlier.promise : Promise.resolve({ data: 'synthetic' }) },
    })
    await f.loadOrder()
    const pending = f.handleDownloadFulfillment('A-child')
    f.switchOrder('B')
    await f.loadOrder()
    earlier.resolve({ data: 'old synthetic' })
    await pending
    assert.deepEqual(f.calls.clicks, [])
    await f.handleDownloadFulfillment('A-child')
    await f.handleDownloadFulfillment('B-child')
    assert.deepEqual(seen, ['A-child', 'B-child'])
    assert.deepEqual(f.calls.clicks, ['fulfillment-B-child.txt'])
    assert.deepEqual(f.calls.revoked, ['blob:synthetic'])
  })
  test(label + ': mismatching receipt is never rendered', async () => {
    const f = fixture(guest, { detail: async () => receipt('unrelated') })
    await f.loadOrder()
    assert.equal(f.order.value, null)
  })
}
test('guest: proof clear invalidates pending detail', async () => {
  const earlier = deferred()
  const f = fixture(true, { detail: () => earlier.promise })
  const pending = f.loadOrder()
  f.auth.value = { email: '', order_password: '' }
  f.invalidate()
  earlier.resolve(receipt('A'))
  await pending
  assert.equal(f.order.value, null)
})
test('registered: confirmation for old order never cancels new order', async () => {
  const confirmation = deferred()
  const f = fixture(false, { confirm: () => confirmation.promise })
  await f.loadOrder()
  const pending = f.cancelOrder()
  f.switchOrder('B')
  await f.loadOrder()
  confirmation.resolve(true)
  await pending
  assert.deepEqual(f.calls.cancels, [])
})
test('registered: current confirmation cancels exact verified order', async () => {
  const f = fixture(false)
  await f.loadOrder()
  await f.cancelOrder()
  assert.deepEqual(f.calls.cancels, ['A'])
})
