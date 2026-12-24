import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function setup(initiallyHidden = false) {
  const source = fs.readFileSync(new URL('../src/components/BottomNav.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
    .replace(/import\s+[^;]+;/g, '')
  const timers = new Map()
  const deadlines = new Map()
  const requests = []
  const listeners = new Map()
  let timerId = 0, now = 0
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
    setTimeout(callback,delay){deadlines.set(++timerId,{callback,delay});return timerId},
  }
  const fetch = (url, options) => new Promise((resolve, reject) => {
    assert.equal(url, '/api/koshop-seller/messages/unread-count')
    requests.push({ resolve, reject, signal: options?.signal })
  })
  const unread = new Function('onBeforeUnmount', 'onMounted', 'ref', 'document', 'window',
    'fetch', 'clearInterval', 'clearTimeout', 'House', 'MessageCircle', 'ClipboardList', 'Package', 'Wallet',
    'Settings', 'performance', stripTypeScriptTypes(source) + ';return unread')(
    callback => { unmount = callback }, callback => { mount = callback }, value => ({ value }),
    document, window, fetch, id => timers.delete(id), id => deadlines.delete(id),
    undefined,undefined,undefined,undefined,undefined,undefined,{now:()=>now})
  return {
    unread, timers, deadlines, requests, mount, unmount,
    visibility(hidden) { document.hidden = hidden; listeners.get('visibilitychange')?.() },
    tick() { now+=5000; for (const callback of timers.values()) callback() },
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

test('stalled unread fetch or body releases the single-flight slot at a bounded deadline',async()=>{
 for(const stage of ['fetch','body']){
  const view=setup();view.mount()
  finish(view.requests[0],5);await settle()
  view.tick();const old=view.requests[1]
  let finishBody
  if(stage==='body')old.resolve({ok:true,status:200,json:()=>new Promise(resolve=>{finishBody=resolve})})
  await settle()
  assert.equal(view.deadlines.size,1,'Every in-flight badge request needs an absolute deadline')
  const {callback,delay}=[...view.deadlines.values()][0]
  assert.ok(delay>=5000&&delay<=15000,'Bounded badge deadline must allow normal polling')
  callback();await settle()
  assert.equal(old.signal.aborted,true)
  assert.equal(view.unread.value,5)
  assert.equal(view.deadlines.size,0)
  view.tick();assert.equal(view.requests.length,3)
  finish(view.requests[2],2);await settle()
  if(stage==='fetch')finish(old,99);else finishBody({ok:true,count:99})
  await settle();assert.equal(view.unread.value,2)
  view.unmount();assert.equal(view.deadlines.size,0)
 }
})
test('temporary unread response does not wait on irrelevant or stalled error body',async()=>{
 const view=setup();view.mount();finish(view.requests[0],5);await settle()
 view.tick()
 let readErrorBody=false
 view.requests[1].resolve({ok:false,status:503,json:()=>{readErrorBody=true;return new Promise(()=>{})}})
 await settle()
 assert.equal(readErrorBody,false)
 assert.equal(view.unread.value,5)
 view.tick();assert.equal(view.requests.length,3)
 finish(view.requests[2],1);await settle()
 assert.equal(view.unread.value,1);view.unmount()
})


test('repeated upstream unavailability backs off 10/20/30 seconds and successful reads restore cadence',async()=>{
 const view=setup();view.mount();finish(view.requests[0],7);await settle()
 view.tick();finish(view.requests[1],0,false);await settle()
 view.tick();assert.equal(view.requests.length,3,'First failure allows next ordinary tick')
 finish(view.requests[2],0,false);await settle()
 assert.equal(view.unread.value,7)
 view.tick();assert.equal(view.requests.length,3,'Second failure must not retry after five seconds')
 view.visibility(true);view.visibility(false)
 assert.equal(view.requests.length,3,'Visibility churn cannot bypass an upstream cooldown')
 view.tick();assert.equal(view.requests.length,4)
 view.requests[3].reject(Error('synthetic transport unavailable'));await settle()
 for(let i=0;i<3;i++){view.tick();assert.equal(view.requests.length,4)}
 view.tick();assert.equal(view.requests.length,5)
 finish(view.requests[4],0,false);await settle()
 for(let i=0;i<5;i++){view.tick();assert.equal(view.requests.length,5)}
 view.tick();assert.equal(view.requests.length,6)
 finish(view.requests[5],2);await settle()
 view.tick();assert.equal(view.requests.length,7,'Successful verified response resets the cooldown')
 finish(view.requests[6],0);await settle()
 assert.equal(view.unread.value,0);view.unmount()
})

test('a cancelled hidden request does not increase failure backoff or restore an old badge',async()=>{
 const view=setup();view.mount();finish(view.requests[0],6);await settle()
 view.tick();finish(view.requests[1],0,false);await settle()
 view.tick();const old=view.requests[2]
 view.visibility(true);await settle();view.visibility(false)
 assert.equal(view.requests.length,4)
 finish(old,0,false);await settle()
 finish(view.requests[3],0,false);await settle()
 // The old aborted request must not add a third failure (20 sec cooldown).
 view.tick();assert.equal(view.requests.length,4)
 view.tick();assert.equal(view.requests.length,5)
 finish(view.requests[4],1);await settle()
 assert.equal(view.unread.value,1);view.unmount()
})
