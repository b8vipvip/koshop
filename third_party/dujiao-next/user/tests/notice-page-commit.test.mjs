import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('failed notice pagination leaves the page indicator and rows aligned, allowing retry', async () => {
  const source = fs.readFileSync(new URL('../src/views/Notice.vue', import.meta.url), 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*$/gm, '')
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const pending = []
  let mount
  const debounce = fn => Object.assign((...args) => fn(...args), { cancel() {} })
  const view = new Function('ref', 'onMounted', 'onUnmounted', 'useRouter', 'useI18n',
    'useAppStore', 'usePageSeo', 'postAPI', 'debounceAsync', 'window', 'console',
    code + '\nreturn { currentPage, notices, changePage, loading }')(
    value => ({ value }), callback => { mount = callback }, () => {}, () => ({}),
    () => ({ t: value => value }), () => ({}), () => {},
    { list: params => new Promise((resolve, reject) => pending.push({ params, resolve, reject })) },
    debounce, { scrollTo() {} }, { error() {} })
  const finish = async (request, page) => {
    request.resolve({ data: { data: [{ id: page }], pagination: { total: 25, total_page: 3 } } })
    await Promise.resolve()
  }
  mount()
  assert.deepEqual(pending[0].params, { type: 'notice', page: 1, page_size: 12 })
  await finish(pending.shift(), 1)

  view.changePage(view.currentPage.value + 1)
  assert.equal(pending[0].params.page, 2)
  pending.shift().reject(new Error('synthetic temporary failure'))
  await Promise.resolve()
  assert.deepEqual([view.currentPage.value, view.notices.value[0].id, view.loading.value], [1, 1, false])

  view.changePage(view.currentPage.value + 1)
  view.changePage(view.currentPage.value + 1)
  assert.deepEqual(pending.map(entry => entry.params.page), [2])
  await finish(pending.shift(), 2)
  assert.deepEqual([view.currentPage.value, view.notices.value[0].id, view.loading.value], [2, 2, false])
})
