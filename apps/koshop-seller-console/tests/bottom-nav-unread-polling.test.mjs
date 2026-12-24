import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function setup(initiallyHidden = false) {
  const source = fs.readFileSync(new URL('../src/components/BottomNav.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
    .replace(/import\s+[^;]+;/g, '')
  const timers = new Map()
  const requests = []
  const listeners = new Map()
  let timerId = 0
  let mount, unmount
  const document = {
    hidden: initiallyHidden,
    addEventListener: (event, listener) => listeners.set(event, listener),
    removeEventListener: (event, listener) => {
      if (listeners.get(event) === listener) listeners.delete(event)
    },
  }
  const window = {
    setInterval(callback, delay) {
      assert.equal(delay, 5000)
      timers.set(++timerId, callback)
      return timerId
    },
  }
  const fetch = (url, options) => new Promise((resolve, reject) => {
    assert.equal(url, '/api/koshop-seller/messages/unread-count')
    requests.push({ resolve, reject, signal: options?.signal })
  })
  const unread = new Function('onBeforeUnmount', 'onMounted', 'ref', 'document', 'window',
    'fetch', 'clearInterval', 'House', 'MessageCircle', 'ClipboardList', 'Package', 'Wallet',
    'Settings', stripTypeScriptTypes(source) + ';return unread')(
    callback => { unmount = callback }, callback => { mount = callback }, value => ({ value }),
    document, window, fetch, id => timers.delete(id))
  return {
    unread, timers, requests, mount, unmount,
    visibility(hidden) { document.hidden = hidden; listeners.get('visibilitychange')?.() },
    tick() { for (const callback of timers.values()) callback() },
  }
}

const settle = () => new Promise(setImmediate)
const finish = (request, count, ok = true) => request.resolve({ ok, status: ok ? 200 : 503, json: async () => ({ ok, count }) })

test('visible polling is single-flight; hiding cancels obsolete requests and returning fetches fresh count', async () => {
  const view = setup()
  view.mount()
  assert.equal(view.requests.length, 1)
  view.tick()
  assert.equal(view.requests.length,1)
  view.visibility(true)
  assert.equal(view.timers.size, 0)
  assert.equal(view.requests[0].signal.aborted,true)
  view.visibility(false)
  view.tick()
  assert.equal(view.requests.length, 2)
  assert.equal(view.timers.size, 1)

  finish(view.requests[1], 4)
  await settle()
  assert.equal(view.unread.value, 4)
  finish(view.requests[0], 99)
  await settle()
  assert.equal(view.unread.value,4,'an ignored late hidden response cannot replace current count')
  view.tick()
  assert.equal(view.requests.length, 3)
  finish(view.requests[2], 99, false)
  await settle()
  assert.equal(view.unread.value, 4)
  view.tick()
  assert.equal(view.requests.length, 4)
  finish(view.requests[3], 0)
  await settle()
  assert.equal(view.unread.value, 0)
  view.unmount()
})

test('a hidden mount waits for visibility, and unmount aborts and ignores a late result', async () => {
  const view = setup(true)
  view.mount()
  assert.equal(view.requests.length, 0)
  assert.equal(view.timers.size, 0)
  view.visibility(false)
  assert.equal(view.requests.length, 1)
  assert.equal(view.timers.size, 1)
  view.requests[0].resolve({ ok: true, json: () => new Promise(resolve => { view.finishBody = resolve }) })
  await settle()
  view.unmount()
  assert.equal(view.requests[0].signal.aborted, true)
  assert.equal(view.timers.size, 0)
  view.finishBody({ ok:true,count: 99 })
  await settle()
  assert.equal(view.unread.value, 0)
  view.visibility(true)
  view.visibility(false)
  assert.equal(view.requests.length, 1)
})

test('an invalid successful count preserves the unread badge and the next valid zero clears it', async () => {
  const view = setup()
  view.mount()
  finish(view.requests[0], 7)
  await settle()
  assert.equal(view.unread.value, 7)

  for (const payload of [{}, null, { ok:true,count: null }, { ok:true,count: '0' }, { ok:true,count: '' },
    { ok:true,count: true }, { ok:true,count: -1 }, { ok:true,count: 1.5 }, { ok:true,count: Number.MAX_SAFE_INTEGER + 1 }, {ok:false,count:0},{count:0}]) {
    view.tick()
    view.requests.at(-1).resolve({ ok: true, json: async () => payload })
    await settle()
    assert.equal(view.unread.value, 7, JSON.stringify(payload))
  }

  view.tick()
  finish(view.requests.at(-1), 0)
  await settle()
  assert.equal(view.unread.value, 0)
  view.unmount()
})

test('an explicit authorization denial clears the scoped badge without treating it as a known zero',async()=>{
  const view=setup()
  view.mount()
  finish(view.requests[0],7)
  await settle()
  assert.equal(view.unread.value,7)
  view.tick()
  view.requests[1].resolve({ok:false,status:403,json:async()=>{throw Error('invalid body')}})
  await settle()
  assert.equal(view.unread.value,null)
  view.tick()
  finish(view.requests[2],0)
  await settle()
  assert.equal(view.unread.value,0)
  view.unmount()
})
