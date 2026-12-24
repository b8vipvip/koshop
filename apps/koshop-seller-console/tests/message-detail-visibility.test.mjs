import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, createRenderer, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { clearIdempotencyKey, getOrCreateIdempotencyKey, isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'

test('hiding the seller chat pauses polling, not an explicit send; route exit and unmount still abort it', async () => {
  const file = fs.readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const slice = (start, end) => file.slice(file.indexOf(start), file.indexOf(end))
  const script = stripTypeScriptTypes(
    slice('const initialLoaded', 'const selectQuick') +
    slice('async function send(', 'async function upload(') +
    slice('function stop', '</script>'))
  const calls = []
  const outcomes = []
  const listeners = new Map()
  const intervals = new Map()
  let seq = 0
  const route = ref({ chatId: 'fixture-a', readOnly: false })
  const document = {
    hidden: false,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name) },
  }
  const window = {
    setTimeout: () => ++seq,
    setInterval: callback => { intervals.set(++seq, callback); return seq },
  }
  const fetch = (url, init) => new Promise((resolve, reject) => {
    assert.equal(init.method, 'POST')
    calls.push({ url, init, resolve })
    init.signal.addEventListener('abort', () => reject(new DOMException('synthetic abort', 'AbortError')), { once: true })
  })
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) }
  const durableKey = (chatId, action, payload) => getOrCreateIdempotencyKey(chatId, action, payload, storage)
  const clearKey = (chatId, action, payload, requestId) => clearIdempotencyKey(chatId, action, payload, requestId, storage)
  const bind = new Function('ref', 'computed', 'watch', 'onMounted', 'onBeforeUnmount',
    'route', 'document', 'window', 'clearInterval', 'clearTimeout', 'fetch', 'outcomes', 'isUncertainMessageRequest', 'uncertainMessageRequestText', 'getOrCreateIdempotencyKey', 'clearIdempotencyKey', 'listPendingIdempotencyKeys', 'clearIdempotencyKeyByRequestId', 'h',
    `const readOnly = computed(() => route.value.readOnly), picker = ref(''), choices = ref([]), keyword = ref('');
     const more = ref(false), quickPage = ref(false), conversation = ref({}), messages = ref([]);
     const hasOlder = ref(false), loadingOlder = ref(false), error = ref('');
     const conversationLoader = { cancel(){} };
     function load() {} function pollNewer() {} function appendMessages() {} function saveDraft() {}
     ${script}
     return () => h('button',{ onClick: () => void send('synthetic', ok => outcomes.push(ok)) },'Send');`)
  let click
  const renderer = createRenderer({
    insert(node, parent) { node.parent = parent },
    remove() {},
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText() {},
    setElementText() {},
    parentNode: node => node.parent,
    nextSibling: () => null,
    patchProp(_node, key, _prev, value) { if (key === 'onClick') click = value },
  })
  const app = renderer.createApp({ setup: () => bind(ref, computed, watch, onMounted, onBeforeUnmount,
    route, document, window, id => intervals.delete(id), () => {}, fetch, outcomes, isUncertainMessageRequest, uncertainMessageRequestText, durableKey, clearKey, () => [], () => false, h) })
  const visibility = hidden => { document.hidden = hidden; listeners.get('visibilitychange')() }
  const settle = () => new Promise(setImmediate)
  app.mount({})
  assert.equal(intervals.size, 1)
  click()
  assert.equal(calls.length, 1)
  visibility(true)
  assert.equal(intervals.size, 0)
  assert.equal(calls[0].init.signal.aborted, false)
  visibility(false)
  assert.equal(intervals.size, 1)
  assert.equal(calls[0].init.signal.aborted, false)
  assert.equal(calls.length, 1)
  calls[0].resolve({ ok: true, json: async () => ({ ok: true }) })
  await settle()
  assert.deepEqual(outcomes, [true])

  click()
  route.value = { chatId: 'fixture-b', readOnly: true }
  await nextTick()
  await settle()
  assert.equal(calls[1].init.signal.aborted, true)
  assert.equal(intervals.size, 0)
  assert.deepEqual(outcomes, [true, false])
  route.value = { chatId: 'fixture-c', readOnly: false }
  await nextTick()
  click()
  assert.match(calls[2].url, /fixture-c/)
  app.unmount()
  await settle()
  assert.equal(calls[2].init.signal.aborted, true)
  assert.equal(intervals.size, 0)
  assert.equal(listeners.size, 0)
  assert.equal(calls.length, 3)
  assert.deepEqual(outcomes, [true, false, false])
})

test('explicit seller read sends the displayed message ID and ignores late responses', async () => {
  const file=fs.readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
  const source=stripTypeScriptTypes(file.slice(file.indexOf('async function read('),file.indexOf('async function load(')))
  const calls=[]
  const route={value:{chatId:'fixture'}}
  const fetch=(url,init)=>new Promise(resolve=>calls.push({url,init,resolve}))
  const read=new Function('readOnly','route','fetch','beginOperation', 'let lastRead;'+source+';return read')(
    {value:false},route,fetch,()=>({controller:new AbortController(),finish(){}}))
  const first=read('fixture',10), second=read('fixture',20)
  assert.deepEqual(calls.map(x=>JSON.parse(x.init.body)),[{messageId:10},{messageId:20}])
  calls[1].resolve({ok:true});await second
  calls[0].resolve({ok:true});await first
  await read('fixture',10)
  await read('fixture',20)
  assert.equal(calls.length,2,'Late response cannot regress acknowledged cursor')
})
