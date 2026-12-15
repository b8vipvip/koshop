import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function fixture() {
  const source = readFileSync(new URL('../src/pages/MessagesPage.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const requests = []
  let mount, unmount, poll
  const document = { hidden: false, addEventListener() {}, removeEventListener() {} }
  const vue = {
    ref: value => ({ value }),
    computed: fn => ({ get value() { return fn() } }),
    onMounted: fn => { mount = fn },
    onBeforeUnmount: fn => { unmount = fn },
  }
  const require = name => {
    if (name === 'vue') return vue
    if (name === '../router') return { route: { value: { path: '/messages', chatId: null } } }
    if (name === '../utils/conversation-list.mjs') return {
      mergeConversationItems: (existing, fresh) => [...existing, ...fresh],
      canLoadMoreConversations: () => false,
      isConversationScanLimited: () => false,
    }
    return {}
  }
  const fetch = (url, { signal }) => new Promise((resolve, reject) => {
    requests.push({ url, signal, reject, reply: id => resolve({ ok: true, json: async () => ({ ok: true, items: [{ id }] }) }) })
  })
  const state = new Function('require', 'exports', 'fetch', 'document', 'window', 'clearInterval',
    outputText + '\nreturn { select, items, error: tip, visibility, load };')(
    require, {}, fetch, document, { setInterval: fn => { poll = fn; return 1 } }, () => { poll = undefined },
  )
  mount()
  return { ...state, requests, document, poll: () => poll?.(), unmount }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('switching filters immediately fetches the new selection and rejects a late success', async () => {
  const page = fixture()
  page.select('filter', 'starred')
  assert.equal(page.requests.length, 2)
  assert.match(page.requests[1].url, /filter=starred/)
  assert.equal(page.requests[0].signal.aborted, true)
  page.poll()
  assert.equal(page.requests.length, 2, 'the same selection is not fetched twice')
  page.requests[1].reply('new')
  page.requests[0].reply('old')
  await settle()
  assert.deepEqual(page.items.value, [{ id: 'new' }])
})

test('late errors and hidden or unmounted responses do not update the page', async () => {
  const page = fixture()
  page.select('tab', 'important')
  page.requests[0].reject(Error('stale error'))
  await settle()
  assert.equal(page.error.value, '')
  page.document.hidden = true
  page.visibility()
  page.requests[1].reply('hidden')
  await settle()
  assert.deepEqual(page.items.value, [])
  page.document.hidden = false
  page.visibility()
  assert.match(page.requests[2].url, /tab=important/)
  page.unmount()
  page.requests[2].reply('unmounted')
  await settle()
  assert.deepEqual(page.items.value, [])
})


test('rapid tab and filter changes invalidate all older requests', async () => {
  const page = fixture()
  page.select('tab', 'important')
  page.select('filter', 'starred')
  assert.equal(page.requests.length, 3)
  assert.equal(page.requests[0].signal.aborted, true)
  assert.equal(page.requests[1].signal.aborted, true)
  assert.match(page.requests[2].url, /tab=important&filter=starred/)

  page.requests[2].reply('latest')
  page.requests[1].reply('stale-tab')
  page.requests[0].reply('stale-default')
  await settle()

  assert.deepEqual(page.items.value, [{ id: 'latest' }])
})
