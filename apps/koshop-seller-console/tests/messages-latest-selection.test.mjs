import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as conversationList from '../src/utils/conversation-list.mjs'

function fixture() {
  const source = readFileSync(new URL('../src/pages/MessagesPage.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const requests = [], deadlines=new Map()
  let sequence=0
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
    if (name === '../utils/conversation-list.mjs') return conversationList
    return {}
  }
  const fetch = (url, { signal,method,body }) => new Promise((resolve, reject) => {
    const size=Number(new URL(url,'http://fixture.invalid').searchParams.get('pageSize'))
    requests.push({ url, signal, method,body,reject, resolve, reply: id => resolve({ ok: true, json: async () => ({ ok: true, items: [{ id }],pagination:{page:1,pageSize:size,total:1,availableTotal:1,candidateLimit:size,truncated:false}}) }) })
  })
  const state = new Function('require', 'exports', 'fetch', 'document', 'window', 'clearInterval', 'clearTimeout',
    outputText + '\nreturn { select, items, error: tip, visibility, load,displayLimit,loading,toggleFlag,flagPending };')(
    require, {}, fetch, document, { setInterval: fn => { poll = fn; return 1 },setTimeout:(fn,ms)=>{deadlines.set(++sequence,{fn,ms});return sequence} }, () => { poll = undefined },id=>deadlines.delete(id),
  )
  mount()
  return { ...state, requests, deadlines, document, poll: () => poll?.(), unmount }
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
  page.requests[1].reply(2)
  page.requests[0].reply(1)
  await settle()
  assert.deepEqual(page.items.value, [{ id: 2 }])
})

test('late errors and hidden or unmounted responses do not update the page', async () => {
  const page = fixture()
  page.select('tab', 'important')
  page.requests[0].reject(Error('stale error'))
  await settle()
  assert.equal(page.error.value, '')
  page.document.hidden = true
  page.visibility()
  page.requests[1].reply(3)
  await settle()
  assert.deepEqual(page.items.value, [])
  page.document.hidden = false
  page.visibility()
  assert.match(page.requests[2].url, /tab=important/)
  page.unmount()
  page.requests[2].reply(4)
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

  page.requests[2].reply(5)
  page.requests[1].reply(6)
  page.requests[0].reply(7)
  await settle()

  assert.deepEqual(page.items.value, [{ id: 5 }])
})

test('current inbox read denial clears old snapshot before body decode',async()=>{
 const page=fixture();page.requests[0].reply(1);await settle()
 assert.deepEqual(page.items.value,[{id:1}])
 const request=page.load(false)
 let readBody=false,cancelled=false
 page.requests[1].resolve({ok:false,status:403,body:{cancel:async()=>{cancelled=true}},json:()=>{readBody=true;return new Promise(()=>{})}})
 await settle()
 assert.deepEqual(page.items.value,[])
 assert.equal(page.displayLimit.value,100)
 assert.equal(page.loading.value,false)
 assert.equal(readBody,false);assert.equal(cancelled,true)
 await request
 page.unmount()
})
test('inbox deadline releases stalled fetch or body, preserves snapshot and retries',async()=>{
 for(const stage of ['fetch','body']){
  const page=fixture();page.requests[0].reply(1);await settle()
  const request=page.load(false,200);const old=page.requests[1]
  let finishBody
  if(stage==='body')old.resolve({ok:true,status:200,json:()=>new Promise(resolve=>{finishBody=resolve})})
  await settle()
  const deadline=[...page.deadlines.values()].find(x=>x.ms>=10000)
  assert.ok(deadline,'live inbox fetch and body must both have an absolute deadline')
  deadline.fn();await request
  assert.equal(old.signal.aborted,true);assert.equal(page.loading.value,false)
  assert.deepEqual(page.items.value,[{id:1}]);assert.equal(page.displayLimit.value,100)
  assert.match(page.error.value,/超时/)
  const retry=page.load(false,200);page.requests[2].reply(2);await retry
  if(stage==='fetch')old.reply(8);else finishBody({ok:true,items:[{id:8}]})
  await settle()
  assert.deepEqual(page.items.value,[{id:2}]);assert.equal(page.displayLimit.value,200)
  page.unmount()
 }
})

test('same conversation flag is single-flight until the verified refresh settles',async()=>{
 const page=fixture();page.requests[0].reply(21);await settle()
 const first=page.toggleFlag(page.items.value[0],'star')
 const duplicate=page.toggleFlag(page.items.value[0],'star')
 assert.equal(page.requests.length,2,'Double-click cannot dispatch a parallel toggle for the same row and flag')
 assert.equal(page.flagPending.value['21:star'],true)
 await duplicate
 assert.equal(page.requests[1].method,'POST')
 assert.deepEqual(JSON.parse(page.requests[1].body),{value:true})
 page.requests[1].resolve({ok:true,status:200,json:async()=>({ok:true,value:true})})
 await settle()
 assert.equal(page.items.value[0].isStarred,true,'Only verified acknowledgement can update current row before refresh')
 assert.equal(page.flagPending.value['21:star'],true)
 assert.equal(page.requests.length,3)
 const size=100
 page.requests[2].resolve({ok:true,status:200,json:async()=>({ok:true,items:[{id:21,isStarred:true}],pagination:{page:1,pageSize:size,total:1,availableTotal:1,candidateLimit:size,truncated:false}})})
 await first
 assert.equal(page.items.value[0].isStarred,true)
 assert.equal(page.flagPending.value['21:star'],undefined)
 const next=page.toggleFlag(page.items.value[0],'star')
 assert.deepEqual(JSON.parse(page.requests[3].body),{value:false})
 page.requests[3].resolve({ok:false,status:503,json:async()=>({ok:false})});await next
 assert.equal(page.items.value[0].isStarred,true)
 page.unmount()
})
test('obsolete flag rejection from earlier filter does not overwrite current view',async()=>{
 const page=fixture();page.requests[0].reply(21);await settle()
 const pending=page.toggleFlag(page.items.value[0],'pin')
 page.select('filter','starred')
 page.requests[2].reply(22);await settle()
 page.requests[1].resolve({ok:false,status:403,json:async()=>({ok:false,message:'old denied'})});await pending
 assert.deepEqual(page.items.value,[{id:22}])
 assert.equal(page.error.value,'')
 page.unmount()
})
test('unconfirmed flag request releases its row slot and refuses a malformed success',async()=>{
 const page=fixture();page.requests[0].reply(21);await settle()
 const pending=page.toggleFlag(page.items.value[0],'pin')
 const old=page.requests[1]
 old.resolve({ok:true,status:200,json:()=>new Promise(()=>{})})
 await settle()
 const deadline=[...page.deadlines.values()].find(x=>x.ms>=10000)
 assert.ok(deadline,'Flag mutation response body needs an absolute deadline')
 deadline.fn();await pending
 assert.equal(old.signal.aborted,true)
 assert.equal(page.items.value[0].isPinned,undefined)
 assert.match(page.error.value,/未确认/)
 assert.equal(page.flagPending.value['21:pin'],undefined)
 const retry=page.toggleFlag(page.items.value[0],'pin')
 assert.deepEqual(JSON.parse(page.requests[2].body),{value:true})
 page.requests[2].resolve({ok:true,status:200,json:async()=>({ok:true,value:false})});await retry
 assert.equal(page.items.value[0].isPinned,undefined)
 assert.match(page.error.value,/未确认/)
 assert.equal(page.requests.length,3,'Malformed acknowledgement must not confirm or toggle the row')
 page.unmount()
})
