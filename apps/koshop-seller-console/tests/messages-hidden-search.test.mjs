import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, createRenderer, h, onBeforeUnmount, onMounted, ref } from 'vue'
import {conversationRefreshPlan,canLoadMoreConversations,isConversationScanLimited,validateLiveConversationPage} from '../src/utils/conversation-list.mjs'

test('hiding the inbox cancels the pending keyword, and returning fetches the current keyword once', async () => {
  const source = fs.readFileSync(new URL('../src/pages/MessagesPage.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm, '')
  const listeners = new Map(), timeouts = new Map(), intervals = new Map(), calls = []
  let id = 0, now = 0
  const document = {
    hidden: false,
    addEventListener(name, handler) { listeners.set(name, handler) },
    removeEventListener(name) { listeners.delete(name) },
  }
  const window = {
    setTimeout(callback, delay) { assert.ok(delay===180||delay===15000); timeouts.set(++id, callback); return id },
    setInterval(callback, delay) { assert.equal(delay, 2500); intervals.set(++id, callback); return id },
  }
  const fetch = async url => {
    const query = new URL(url, 'http://localhost').searchParams
    calls.push([query.get('keyword'), document.hidden, query.get('poll')])
    const size=Number(query.get('pageSize'))
    return {ok:true,json:async()=>({ok:true,items:[],pagination:{page:1,pageSize:size,total:0,availableTotal:0,candidateLimit:size,truncated:false}})}
  }
  const setup = new Function('ref', 'computed', 'onMounted', 'onBeforeUnmount', 'h', 'document', 'window',
    'clearTimeout', 'clearInterval', 'fetch', 'performance', 'conversationRefreshPlan', 'canLoadMoreConversations', 'isConversationScanLimited','validateLiveConversationPage',
    stripTypeScriptTypes(source) + `\nreturn () => h('input', { onInput: value => { keyword.value = value; scheduleSearch() } })`)
  let input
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
    patchProp(_node, key, _prev, value) { if (key === 'onInput') input = value },
  })
  const app = renderer.createApp({ setup: () => setup(ref, computed, onMounted, onBeforeUnmount, h, document, window,
    handle => timeouts.delete(handle), handle => intervals.delete(handle), fetch, { now:()=>now }, conversationRefreshPlan, canLoadMoreConversations, isConversationScanLimited,validateLiveConversationPage) })
  const settle = () => new Promise(setImmediate)
  const visibility = hidden => { document.hidden = hidden; listeners.get('visibilitychange')() }
  app.mount({})
  await settle()
  assert.deepEqual(calls, [[null, false, null]])

  input('needle')
  const queuedCallback = [...timeouts.values()][0]
  assert.ok(queuedCallback)
  visibility(true)
  queuedCallback() // Also cover a callback already taken from the timer queue.
  await settle()
  assert.deepEqual(calls, [[null, false, null]])
  assert.equal(timeouts.size, 0)
  assert.equal(intervals.size, 0)

  visibility(false)
  await settle()
  assert.deepEqual(calls, [[null, false, null], ['needle', false, null]])
  assert.equal(intervals.size, 1)
  ;[...intervals.values()][0]()
  await settle()
  assert.equal(calls.length,2,'broad search must not issue a partial or immediate full poll')
  now=10000
  ;[...intervals.values()][0]()
  await settle()
  assert.deepEqual(calls.at(-1), ['needle', false, null],'broad search refreshes its full authorized window')
  input('unmount')
  const unmountedCallback = [...timeouts.values()][0]
  app.unmount()
  unmountedCallback()
  await settle()
  assert.equal(calls.length, 3)
  assert.equal(timeouts.size, 0)
  assert.equal(intervals.size, 0)
  assert.equal(listeners.size, 0)
})
