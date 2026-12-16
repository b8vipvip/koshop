import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const { outputText } = ts.transpileModule(readFileSync(new URL('../src/router.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function browser({ entries = [{ path: '/products/fixture', state: null }], index = 0 } = {}) {
  entries = structuredClone(entries)
  let listener = () => {}
  const calls = []
  const location = { get pathname() { return entries[index].path } }
  const history = {
    get length() { return entries.length },
    get state() { return entries[index].state },
    pushState(state, title, path) {
      entries.splice(index + 1, entries.length, { path, state })
      index++
      calls.push('push:' + path)
    },
    back() {
      calls.push('back')
      if (index > 0) { index--; listener() }
    },
    forward() {
      calls.push('forward')
      if (index < entries.length - 1) { index++; listener() }
    },
  }
  const vue = { ref: value => ({ value }), computed: fn => ({ get value() { return fn() } }) }
  function load() {
    const exports = {}
    new Function('require', 'exports', 'history', 'location', 'addEventListener', 'scrollTo', outputText)(
      name => name === 'vue' ? vue : {}, exports, history, location,
      (type, fn) => { assert.equal(type, 'popstate'); listener = fn }, () => {},
    )
    return exports
  }
  return { load, history, calls, snapshot: () => structuredClone({ entries, index }) }
}

test('fresh direct detail with external predecessor and stale forward entries uses its list fallback', () => {
  const b = browser({ entries: [
    { path: 'https://unrelated.invalid/', state: null },
    { path: '/products/fixture', state: { otherFeature: 'preserve on direct document' } },
    { path: '/messages/old-forward', state: { koshopSellerPreviousEntry: true } },
  ], index: 1 })
  const app = b.load()
  app.goBack('/products')
  assert.deepEqual(b.calls, ['push:/products'])
  assert.equal(app.route.value.path, '/products')
  b.history.forward()
  assert.equal(app.route.value.path, '/products')
})

test('popstate keeps console route current across back, forward, and reload', () => {
  const b = browser({ entries: [{ path: '/messages', state: null }] })
  const app = b.load()
  app.navigate('/messages/a')
  app.navigate('/messages/b')
  app.goBack('/messages')
  assert.equal(app.route.value.chatId, 'a')
  b.history.forward()
  assert.equal(app.route.value.chatId, 'b')
  const reloaded = b.load()
  assert.equal(reloaded.route.value.chatId, 'b')
  reloaded.goBack('/messages')
  assert.equal(reloaded.route.value.chatId, 'a')
})

test('a duplicated stack keeps console back; a copied current entry without predecessor falls back', () => {
  const b = browser({ entries: [{ path: '/messages', state: null }] })
  b.load().navigate('/messages/a')
  const duplicate = browser(b.snapshot())
  const app = duplicate.load()
  app.goBack('/products')
  assert.equal(app.route.value.path, '/messages')
  const single = browser({ entries: [b.snapshot().entries[1]] })
  const isolated = single.load()
  isolated.goBack('/messages')
  assert.deepEqual(single.calls, ['push:/messages'])
})
