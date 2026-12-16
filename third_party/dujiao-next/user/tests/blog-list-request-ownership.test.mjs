import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const raw = readFileSync(new URL('../src/views/Blog.vue', import.meta.url), 'utf8')
const source = raw.slice(raw.indexOf('const loading ='), raw.indexOf('</script>'))
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })

function fixture() {
  const pending = []
  const warnings = []
  let search, mount, unmount, queued
  const postAPI = { list: params => new Promise((resolve, reject) => pending.push({
    params, reject,
    reply: (slug, total = 30) => resolve({ data: { data: [{ slug }], pagination: { total, total_page: 3 } } }),
  })) }
  const debounceAsync = fn => Object.assign(() => { queued = fn }, { cancel: () => { queued = undefined } })
  const state = new Function('ref', 'postAPI', 'debounceAsync', 'watch', 'onMounted', 'onUnmounted', 'window', 'console',
    outputText + '\nreturn {posts,loading,currentPage,searchKeyword,changePage,total};')(
    value => ({ value }), postAPI, debounceAsync, (_ref, fn) => { search = fn },
    fn => { mount = fn }, fn => { unmount = fn }, { scrollTo() {} }, { error: (...args) => warnings.push(args) },
  )
  return { ...state, pending, warnings, mount, unmount,
    setSearch(value) { state.searchKeyword.value = value; search() },
    runQueued() { const fn = queued; queued = undefined; return fn?.() },
  }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('old success cannot change pending search or its results and totals', async () => {
  const f = fixture()
  f.mount()
  assert.deepEqual(f.pending[0].params, { type: 'blog', page: 1, page_size: 12 })
  f.setSearch('interim')
  f.pending[0].reply('old', 888)
  await settle()
  assert.equal(f.loading.value, true)
  assert.deepEqual(f.posts.value, [])
  assert.equal(f.total.value, 0)
  const interim = f.runQueued()
  f.setSearch(' newest ')
  const newest = f.runQueued()
  assert.deepEqual(f.pending[2].params, { type: 'blog', page: 1, page_size: 12, search: 'newest' })
  f.pending[2].reply('new', 12)
  await newest
  f.pending[1].reply('stale', 123)
  await interim
  assert.deepEqual(f.posts.value, [{ slug: 'new' }])
  assert.equal(f.total.value, 12)
  assert.equal(f.loading.value, false)
})

test('page loads and search resets while stale errors and unmounted results are ignored', async () => {
  const f = fixture(); f.mount()
  f.pending[0].reply('default')
  await settle()
  f.changePage(2)
  const next = f.runQueued()
  assert.equal(f.pending[1].params.page, 2)
  f.setSearch('query')
  assert.equal(f.currentPage.value, 1)
  f.pending[1].reject(Error('stale'))
  await next
  assert.equal(f.loading.value, true)
  assert.deepEqual(f.warnings, [])
  const result = f.runQueued()
  assert.equal(f.pending[2].params.page, 1)
  f.setSearch('queued')
  f.unmount()
  f.pending[2].reply('removed')
  await result
  assert.deepEqual(f.posts.value, [{slug:'default'}])
  assert.equal(f.runQueued(), undefined)
})
