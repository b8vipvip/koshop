import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { computed, nextTick, ref, watch } from 'vue'

function setup(route) {
  const source = fs.readFileSync(new URL('../src/composables/useProductList.ts', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export /gm, '')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const requests = []
  const timers = []
  const categories = [{ id: 7, slug: 'samples' }]
  const debounce = callback => Object.assign(() => timers.push(callback), { cancel() { timers.length = 0 } })
  const list = new Function('computed', 'ref', 'watch', 'useRouter', 'useRoute', 'productAPI', 'categoryAPI',
    'buildCategoryGroups', 'createCategoryMap', 'normalizeCategoryParentId', 'debounceAsync',
    outputText + '\nreturn useProductList()')(
    computed, ref, watch, () => ({ replace() { assert.fail('initial category must not rewrite the route') } }), () => route,
    { list: params => new Promise(resolve => requests.push({ params, resolve })) },
    { list: async () => ({ data: { data: categories } }) },
    () => [], rows => new Map(rows.map(row => [row.id, row])), () => 0, debounce)
  return { list, requests, timers }
}

const flush = () => new Promise(setImmediate)
const respond = (request, data) => request.resolve({ data: { data, pagination: { total_page: 1 } } })

test('typing while initial products load requests only the latest search without displaying unfiltered rows', async () => {
  const { list, requests, timers } = setup({ name: 'products', params: {} })
  const ready = list.initialize()
  await flush()
  assert.deepEqual(requests[0].params, { page: 1, page_size: 20 })
  list.searchQuery.value = 'n'
  await nextTick()
  list.searchQuery.value = 'needle'
  list.onSearch()
  await nextTick()
  respond(requests[0], [{ id: 'unfiltered' }])
  await flush()
  assert.deepEqual(list.products.value, [])
  assert.equal(list.loading.value, true)
  assert.deepEqual(requests.map(entry => entry.params), [
    { page: 1, page_size: 20 },
    { page: 1, page_size: 20, search: 'needle' },
  ])
  assert.equal(timers.length, 0)
  respond(requests[1], [{ id: 'matched' }])
  await ready
  assert.deepEqual(list.products.value, [{ id: 'matched' }])
  assert.equal(list.loading.value, false)
})

test('initial category route retains its category filter and makes one request when no search changes', async () => {
  const { list, requests, timers } = setup({ name: 'category-products', params: { slug: 'samples' } })
  const ready = list.initialize()
  await flush()
  assert.equal(list.selectedCategory.value, 7)
  assert.deepEqual(requests.map(entry => entry.params), [{ page: 1, page_size: 20, category_id: 7 }])
  respond(requests[0], [{ id: 'category-row' }])
  await ready
  assert.deepEqual(list.products.value, [{ id: 'category-row' }])
  assert.equal(timers.length, 0)
})
