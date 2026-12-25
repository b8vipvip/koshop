import { createSellerTextDraftReceipts } from '../src/utils/seller-text-draft-receipts.mjs'
import { captureSellerArchivedCandidate,sameSellerArchivedCandidate,rememberSellerArchivedCandidate,releaseSellerArchivedPending,sellerArchivedPreviewQuery,sellerArchivedPreviewMessage } from '../src/utils/seller-archived-pending-resolution.mjs'
import { recordSellerCleanupResult } from '../src/utils/message-request-outcome.mjs'
import { createSellerPendingStatusSweep } from '../src/utils/seller-pending-status-sweep.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, createRenderer, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { clearIdempotencyKey, getOrCreateIdempotencyKey, isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'
import { validateSellerMessagePage, isSellerConversationReadDenied } from '../src/utils/conversation-loader.mjs'

test('hiding the seller chat pauses polling, not an explicit send; route exit and unmount still abort it', async () => {
  const file = fs.readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const slice = (start, end) => file.slice(file.indexOf(start), file.indexOf(end))
  const script = stripTypeScriptTypes(
    slice('const initialLoaded', 'const selectQuick') +
    slice('async function openPicker(', 'function appendMessages(') +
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
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name) },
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
  const bind = new Function('sellerArchivedPreviewQuery','sellerArchivedPreviewMessage','captureSellerArchivedCandidate','sameSellerArchivedCandidate','rememberSellerArchivedCandidate','releaseSellerArchivedPending','recordSellerCleanupResult','createSellerPendingStatusSweep','createSellerTextDraftReceipts','getConversationDraft','ensureDraftOwner','isSellerPageCurrent','ref', 'computed', 'watch', 'onMounted', 'onBeforeUnmount',
    'route', 'document', 'window', 'clearInterval', 'clearTimeout', 'fetch', 'outcomes', 'isUncertainMessageRequest', 'uncertainMessageRequestText', 'getOrCreateIdempotencyKey', 'clearIdempotencyKey', 'listPendingIdempotencyKeys', 'clearIdempotencyKeyByRequestId', 'isCommittedSellerMessage', 'h',
    `const pendingOwner={scope:'a'.repeat(64),requests:{getOrCreateIdempotencyKey,clearIdempotencyKey,listPendingIdempotencyKeys,clearIdempotencyKeyByRequestId}};const pendingIdentity={current:()=>pendingOwner,rejectResponse:()=>false};
     const authorizedDraftChat=ref(''),draftConversationAuthorized=computed(()=>Boolean(authorizedDraftChat.value)),composerAvailable=ref(true);const readOnly = computed(() => route.value.readOnly), picker = ref(''), choices = ref([]), keyword = ref(''), choicesLoading=ref(false), nextChoicePage=ref(null);
     const draftsByConversation=ref(new Map());const more = ref(false), quickPage = ref(false), conversation = ref({}), messages = ref([]);
     const hasOlder = ref(false), loadingOlder = ref(false), error = ref('');
     const conversationLoader = { cancel(){} };
     function load() {} function pollNewer() {} function appendMessages() {} function saveDraft() {} function readPresentedTail() {}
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
  const app = renderer.createApp({ setup: () => bind(sellerArchivedPreviewQuery,sellerArchivedPreviewMessage,captureSellerArchivedCandidate,sameSellerArchivedCandidate,rememberSellerArchivedCandidate,releaseSellerArchivedPending,recordSellerCleanupResult,createSellerPendingStatusSweep,createSellerTextDraftReceipts,()=>'',()=>Promise.resolve(),()=>true,ref, computed, watch, onMounted, onBeforeUnmount,
    route, document, window, id => intervals.delete(id), () => {}, fetch, outcomes, isUncertainMessageRequest, uncertainMessageRequestText, durableKey, clearKey, () => [], () => false, isCommittedSellerMessage, h) })
  const visibility = hidden => { document.hidden = hidden; listeners.get('visibilitychange')() }
  const settle = () => new Promise(setImmediate)
  app.mount({})
  assert.equal(intervals.size, 1)
  click()
  await Promise.resolve()
  assert.equal(calls.length, 1)
  visibility(true)
  assert.equal(intervals.size, 0)
  assert.equal(calls[0].init.signal.aborted, false)
  visibility(false)
  assert.equal(intervals.size, 1)
  assert.equal(calls[0].init.signal.aborted, false)
  assert.equal(calls.length, 1)
  calls[0].resolve({ ok: true, json: async () => ({ ok: true, message: { id: 1, sender: 'seller', type: 'text', content: 'synthetic' } }) })
  await settle()
  assert.deepEqual(outcomes, [true])

  click()
  await Promise.resolve()
  route.value = { chatId: 'fixture-b', readOnly: true }
  await nextTick()
  await settle()
  assert.equal(calls[1].init.signal.aborted, true)
  assert.equal(intervals.size, 0)
  assert.deepEqual(outcomes, [true, false])
  route.value = { chatId: 'fixture-c', readOnly: false }
  await nextTick()
  click()
  await Promise.resolve()
  assert.match(calls[2].url, /fixture-c/)
  app.unmount()
  await settle()
  assert.equal(calls[2].init.signal.aborted, true)
  assert.equal(intervals.size, 0)
  assert.equal(listeners.size, 0)
  assert.equal(calls.length, 3)
  assert.deepEqual(outcomes, [true, false, false])
})

function readFixture() {
  const file=fs.readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
  const source=stripTypeScriptTypes(file.slice(file.indexOf('async function read('),file.indexOf('async function load(')))
  const calls=[], denials=[]
  const route={value:{chatId:'fixture'}}
  const fetch=(url,init)=>new Promise(resolve=>calls.push({url,init,resolve}))
  const api=new Function('readOnly','route','fetch','beginOperation','isSellerConversationReadDenied','closeDeniedRead',
    'let lastRead,readViewGeneration=0;const readInFlight=new Map();'+source+
    ';return {read,lastRead:()=>lastRead,changeView(){readViewGeneration++;readInFlight.clear();lastRead=undefined}}')(
    {value:false},route,fetch,()=>({controller:new AbortController(),finish(){}}),
    isSellerConversationReadDenied,()=>denials.push('closed'))
  return {...api,calls,denials,route}
}
const readAck=(data={ok:true})=>({ok:true,json:async()=>data})

test('explicit seller read sends the displayed message ID and ignores late responses', async () => {
  const {read,calls}=readFixture()
  const first=read('fixture',10), second=read('fixture',20)
  await read('fixture',20)
  assert.deepEqual(calls.map(x=>JSON.parse(x.init.body)),[{messageId:10},{messageId:20}])
  calls[1].resolve(readAck());await second
  calls[0].resolve(readAck());await first
  await read('fixture',10)
  await read('fixture',20)
  assert.equal(calls.length,2,'Late response cannot regress acknowledged cursor')
})

test('HTTP 200 with rejected or malformed read acknowledgement does not advance the cursor',async()=>{
  const f=readFixture()
  for(const reply of [readAck({ok:false}),readAck({}),readAck(null),readAck([]),{ok:true,json:async()=>{throw SyntaxError('invalid JSON')}}]){
    const read=f.read('fixture',10)
    f.calls.at(-1).resolve(reply)
    await read
    assert.equal(f.lastRead(),undefined)
  }
  const retry=f.read('fixture',10)
  f.calls.at(-1).resolve(readAck());await retry
  assert.equal(f.lastRead(),10)
  assert.equal(f.calls.length,6)
})

test('current explicit read denial detaches the conversation, stale denial does not',async()=>{
 const f=readFixture()
 const old=f.read('fixture',10)
 f.changeView() // including a re-open of the same chat ID
 f.calls[0].resolve({ok:false,status:403});await old
 assert.deepEqual(f.denials,[])
 const fresh=f.read('fixture',10)
 f.calls[1].resolve({ok:false,status:403});await fresh
 assert.deepEqual(f.denials,['closed'])
})

test('obsolete read body cannot acknowledge a reopened view of the same chat ID',async()=>{
 const f=readFixture()
 let resolveBody,enterBody
 const entered=new Promise(resolve=>{enterBody=resolve})
 const old=f.read('fixture',20)
 f.calls[0].resolve({ok:true,json:()=>{enterBody();return new Promise(resolve=>{resolveBody=resolve})}})
 await entered
 f.changeView()
 resolveBody({ok:true});await old
 assert.equal(f.lastRead(),undefined)
 const fresh=f.read('fixture',20)
 f.calls[1].resolve(readAck());await fresh
 assert.equal(f.lastRead(),20)
})

test('newly loaded tail is read only after visible presentation, not when browsing history or covered by panels', async () => {
  const file=fs.readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
  const slice=(start,end)=>file.slice(file.indexOf(start),file.indexOf(end))
  const script=stripTypeScriptTypes(slice('function appendMessages(', 'async function sendCard(')+slice('const nearBottom', 'async function read('))
  const calls=[], ticks=[]
  const document={hidden:false,documentElement:{scrollHeight:2000},body:{scrollHeight:2000}}
  const route={value:{chatId:'fixture-a'}}
  const messages={value:[{id:10}]}, error={value:''}, lastMessageId={value:10}
  const readOnly={value:false}, quickPage={value:false}, picker={value:''}, more={value:false}
  let tailId='10', tailBottom=550, tailHeight=70, composerTop=600
  const tail={getAttribute:()=>tailId,getBoundingClientRect:()=>({height:tailHeight,bottom:tailBottom})}
  const page={querySelector:selector=>({getBoundingClientRect:()=>selector==='.topbar'?{bottom:64}:{top:composerTop}})}
  const messageStream={value:{lastElementChild:tail,closest:()=>page}}
  const scrolls=[]
  const api=new Function('document','route','messages','error','lastMessageId','readOnly','quickPage','picker','more','messageStream','nextTick','read','mergeMessages','latestMessageId','scrollTo', 'let readViewGeneration=0,innerHeight=800,scrollY=0;'+script+';return {appendMessages,readPresentedTail,presentTail,changeView:()=>readViewGeneration++}')(
    document,route,messages,error,lastMessageId,readOnly,quickPage,picker,more,messageStream,
    ()=>new Promise(resolve=>ticks.push(resolve)),(id,msg)=>calls.push([id,msg]),(old,incoming)=>[...old,...incoming],incoming=>incoming.at(-1).id,(x,y)=>scrolls.push([x,y]))
  const settle=async()=>{ticks.splice(0).forEach(resolve=>resolve());await Promise.resolve()}
  api.appendMessages([{id:11}],false,true)
  assert.deepEqual(calls,[],'Fetching in history must not acknowledge before rendering')
  tailId='11';tailBottom=1200
  await settle()
  assert.deepEqual(calls,[],'Tail below viewport must remain unread')
  tailBottom=650;api.readPresentedTail()
  assert.deepEqual(calls,[],'Fixed composer obscures the tail')
  tailBottom=550;api.readPresentedTail()
  assert.deepEqual(calls,[['fixture-a',11]])
  for(const state of [document,readOnly,quickPage,picker,more]){
    const key=state===document?'hidden':'value', old=state[key]
    state[key]=state===picker?'orders':true
    api.readPresentedTail()
    state[key]=old
  }
  tailHeight=0;api.readPresentedTail();tailHeight=70
  tailBottom=20;api.readPresentedTail()
  tailBottom=550;tailId='10';api.readPresentedTail()
  assert.equal(calls.length,1,'Hidden, obscured, zero-height or stale-rendered tail cannot be read')
  tailId='11'
  const oldView=api.presentTail('fixture-a',true)
  api.changeView()
  await settle();await oldView
  assert.deepEqual(scrolls,[],'Old route generation cannot scroll or acknowledge')
  assert.equal(calls.length,1)
  const current=api.presentTail('fixture-a',true)
  await settle();await current
  assert.deepEqual(scrolls,[[0,2000]])
  assert.equal(calls.length,2)
})

test('historical scroll correction cannot move another conversation after rendering', async () => {
  const file=fs.readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
  const script=stripTypeScriptTypes(file.slice(file.indexOf('async function loadOlder('),file.indexOf('async function send(')))
  const route={value:{chatId:'a'}},messages={value:[{id:11}]},hasOlder={value:true},loadingOlder={value:false},error={value:'old'}
  const document={documentElement:{scrollHeight:1000}},scrolls=[]
  let release, notify
  const tickReached=new Promise(resolve=>notify=resolve)
  const nextTick=()=>new Promise(resolve=>{release=resolve;notify()})
  const api=new Function('route','messages','hasOlder','loadingOlder','error','document','window','clearTimeout','fetch','mergeMessages','nextTick','scrollTo','validateSellerMessagePage','let olderController,scrollY=100,readViewGeneration=0,oldestFetchedMessageId=11;'+script+';return {loadOlder,cancel:()=>{readViewGeneration++;olderController?.abort();olderController=undefined;loadingOlder.value=false}}')(
    route,messages,hasOlder,loadingOlder,error,document,{setTimeout:()=>1},()=>{},
    async()=>({ok:true,json:async()=>({ok:true,items:[{id:10}],pagination:{mode:'older',limit:50,hasOlder:false,hasMore:false,nextBeforeId:10,nextAfterId:10}})}),
    (old,current)=>[...old,...current],nextTick,(x,y)=>scrolls.push([x,y]),validateSellerMessagePage)
  const loading=api.loadOlder()
  await tickReached
  route.value.chatId='b';api.cancel();document.documentElement.scrollHeight=1800
  release();await loading
  assert.deepEqual(scrolls,[],'Old history must not scroll the new conversation')
  assert.equal(error.value,'old','Old history must not clear the new conversation error')
})

