import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const raw = readFileSync(new URL('../src/pages/DataPage.vue', import.meta.url), 'utf8')
const source = raw.slice(raw.indexOf('const props='), raw.indexOf('</script>'))
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })

function fixture() {
  const route = { value: { path: '/products/a' } }
  const pending = []
  let unmount = () => {}
  const fetch = (url, options) => new Promise((resolve, reject) => pending.push({
    url, signal: options.signal, reject,
    reply: id => resolve({ ok: true, json: async () => ({ ok: true, data: { id } }) }),
    replyList: (items, pagination, summary = {}) => resolve({ ok: true, json: async () => ({ ok: true, items, pagination, summary }) }),
  }))
  const state = new Function('ref', 'computed', 'defineProps', 'fetch', 'route', 'watch', 'onMounted', 'onBeforeUnmount',
    outputText + '\nreturn {load,detail,error,loading,pagination,totalPages,changePage,applyFilters,summaryMoney,keyword,status};')(
    value => ({ value }), fn => ({ get value() { return fn() } }),
    () => ({ kind: 'products', title: '商品' }), fetch, route, () => {}, () => {}, fn => { unmount = fn },
  )
  return { ...state, pending, route, unmount: () => unmount() }
}

test('current product displays normally and ignores a late success from the previous route', async () => {
  const f = fixture()
  const a = f.load()
  f.route.value.path = '/products/b'
  const b = f.load()
  assert.equal(f.pending[0].signal?.aborted, true)
  f.pending[1].reply('b')
  await b
  f.pending[0].reply('a')
  await a
  assert.deepEqual(f.detail.value, { id: 'b' })
  assert.equal(f.error.value, '')
})

test('old failures cannot end the current loading state, and unmount cancels current work', async () => {
  const f = fixture()
  const initial = f.load()
  f.pending[0].reply('a')
  await initial
  const previous = f.load()
  f.route.value.path = '/products/b'
  const current = f.load()
  assert.equal(f.detail.value, undefined)
  f.pending[1].reject(Error('late error'))
  await previous
  assert.equal(f.loading.value, true)
  assert.equal(f.error.value, '')
  assert.equal(f.pending[2].signal?.aborted, false)
  f.unmount()
  assert.equal(f.pending[2].signal?.aborted, true)
  f.pending[2].reply('b')
  await current
  assert.equal(f.detail.value, undefined)
})

test('seller data lists paginate through server totals and filters reset to page one', async () => {
  const f = fixture()
  f.route.value.path = '/products'
  const first = f.load()
  assert.match(f.pending[0].url, /page=1/)
  f.pending[0].replyList([{ id: 1 }], { page: 1, pageSize: 20, total: 45 })
  await first
  assert.equal(f.pagination.value.total, 45)
  assert.equal(f.totalPages.value, 3)

  const second = f.changePage(1)
  assert.match(f.pending[1].url, /page=2/)
  f.pending[1].replyList([{ id: 21 }], { page: 2, pageSize: 20, total: 45 })
  await second
  assert.equal(f.pagination.value.page, 2)

  f.keyword.value = '茶'
  const filtered = f.applyFilters()
  assert.match(f.pending[2].url, /page=1/)
  assert.match(f.pending[2].url, /keyword=%E8%8C%B6/)
  f.pending[2].replyList([{ id: 1 }], { page: 1, pageSize: 20, total: 1 })
  await filtered
  assert.equal(f.pagination.value.page, 1)
})

test('finance metrics distinguish unavailable totals from a real zero', () => {
  const f = fixture()
  assert.equal(f.summaryMoney(null), '—')
  assert.equal(f.summaryMoney(undefined), '—')
  assert.equal(f.summaryMoney('0.00'), '¥0.00')
})
