import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import * as publicMessagesModule from '../src/utils/publicChatMessages.mjs'
const {mergePublicChatMessages,validatePublicChatPage}=publicMessagesModule
import { sha256PublicChatFile } from '../src/utils/publicChatFileHash.mjs'
import { safePublicChatMediaURL } from '../src/utils/publicChatMediaURL.mjs'
import { listPublicChatRetryWarnings, recordPublicChatRetryWarning, clearObservedPublicChatRetryWarnings, publicChatRetryWarningPrefix } from '../src/utils/publicChatRetryWarning.mjs'

async function waitForDispatch(view,action) {
  for(let i=0;i<20;i++){
    if(view.calls.some(call=>call.action===action))return
    await Promise.resolve()
  }
  assert.fail('Expected dispatched '+action)
}
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function storage() {
  const rows = new Map()
  return {
    get length() { return rows.size },
    key: index => [...rows.keys()][index] ?? null,
    getItem: key => rows.get(key) ?? null,
    setItem: (key, value) => rows.set(key, value),
    removeItem: key => rows.delete(key)
  }
}

// Execute the actual component script with isolated Vue refs, synthetic auth,
// simulated deferred media prep and a fake fetch. No external account or API.
class FixtureFileReader extends EventTarget {
  readyState=0
  result=null
  readAsArrayBuffer(file) {
    this.readyState=1
    file.arrayBuffer().then(result=>{
      if(this.readyState!==1)return
      this.result=result;this.readyState=2;this.dispatchEvent(new Event('load'))
    },()=>{
      if(this.readyState!==1)return
      this.readyState=2;this.dispatchEvent(new Event('error'))
    })
  }
  abort(){this.readyState=2;this.dispatchEvent(new Event('abort'))}
}
const fixtureHash=(file,signal)=>sha256PublicChatFile(file,signal,{createReader:()=>new FixtureFileReader()})

function fixture({ firstSession = true, secondSession = true, compress = async f => f, hash = fixtureHash, reply, verifyReply, pendingRows = [], sharedStorage, initialBuyerId=101, guestSession, pendingError, pendingListError, pendingAllocateGate, pendingAllocateResult, siteConfig = null } = {}) {
  const source = readFileSync(new URL('../src/components/CustomerChatOverlay.vue', import.meta.url), 'utf8')
  const script = source.split('<script setup lang="ts">')[1].split('</script>')[0]
    .replace(/^import .*$/gm, '')
    .replace('import.meta.env.VITE_PUBLIC_CHAT_API_URL', "'https://example.invalid/chat'")
  const auth = { isAuthenticated: true, user: initialBuyerId===null?null:{ id: initialBuyerId }, token: 'fixture-token-a' }
  const localStorage = sharedStorage || storage()
  const sessionStorage = storage()
  if(guestSession)sessionStorage.setItem('koshop_public_chat:guest',JSON.stringify(guestSession))
  const publicChatSessionKey = id => id ? 'koshop_public_chat:user:' + id : 'koshop_public_chat:guest'
  if (firstSession && !localStorage.getItem(publicChatSessionKey(101))) localStorage.setItem(publicChatSessionKey(101), JSON.stringify({ id: 1, hash: 'fixture-a' }))
  if (secondSession && !localStorage.getItem(publicChatSessionKey(202))) localStorage.setItem(publicChatSessionKey(202), JSON.stringify({ id: 2, hash: 'fixture-b' }))
  localStorage.setItem('koshop_browser_id', 'fixture-browser')
  const calls = []
  // Verification traces are separate so existing assertions on business
  // mutations/history still measure those exact requests.
  const verificationCalls = []
  const allocated = []
  const cleared = []
  let onIdentityChange
  const timeouts=new Map(),intervals=new Map()
  let timerSeq=0,sweepClock=0
  const deps = {
    ref: value => ({ value }),
    computed: getter => ({ get value() { return getter() } }),
    watch: (_source, callback) => { onIdentityChange = callback },
    nextTick: async () => {},
    onMounted: () => {},
    onBeforeUnmount: () => {},
    useRouter: () => ({}),
    useUserAuthStore: () => auth,
    useAppStore: () => ({ config: siteConfig }),
    compressImage: compress,
    sha256PublicChatFile: hash,
    getVideoThumbnail: async () => null,
    publicChatSessionKey,
    safePublicChatMediaURL,
    listPublicChatRetryWarnings, recordPublicChatRetryWarning, clearObservedPublicChatRetryWarnings, publicChatRetryWarningPrefix,
    getPendingPublicChatRequestAtomic: async (_s, chatId, kind, payload, _createId, options) => {
      if(pendingAllocateGate)await pendingAllocateGate({chatId,kind,payload,allocated:allocated.length})
      if(options.signal.aborted||!options.isCurrent())throw Object.assign(Error('stale allocation'),{name:'AbortError'})
      if(pendingError)throw pendingError
      if(pendingAllocateResult){const result=pendingAllocateResult({chatId,kind,payload,allocated:allocated.length,createId:_createId});if(result)return result}
      allocated.push({ chatId, kind, payload })
      return { key: 'fixture-' + chatId + '-' + kind, requestId: 'fixture-request-' + allocated.length }
    },
    listPendingPublicChatRequests: (_s, chatId) => chatId === 1 ? pendingRows : [],
    clearPendingPublicChatRequestAtomic: async (_s, _id, record) => cleared.push(record),
    listPendingPublicChatRequestsAtomic: async (_s, chatId) => {if(pendingListError)throw pendingListError;return chatId===1?pendingRows:[]},
    mergePublicChatMessages,validatePublicChatPage,
    latestPublicChatMessageId: messages => Math.max(0, ...messages.map(m => Number(m.id))),
    localStorage,
    sessionStorage,
    performance:{now:()=>sweepClock},clearInterval:id=>intervals.delete(id),
    window: { localStorage, location: { search: '' }, setInterval: (callback,delay)=>{const id=++timerSeq;intervals.set(id,{callback,delay});return id}, addEventListener: () => {}, removeEventListener: () => {},
      setTimeout: (callback,delay)=>{const id=++timerSeq;timeouts.set(id,{callback,delay});return id},
      clearTimeout: id=>timeouts.delete(id) },
    location: { search: '' },
    document: { hidden: false, body: { style: { overflow: '' } } },
    fetch: async (url, options) => {
      const call = { action: url.pathname.split('/').at(-1), chat: url.searchParams.get('id'), requestId: url.searchParams.get('requestId'), body: options.body, signal: options.signal, queryHash:url.searchParams.get('hash'),afterId:url.searchParams.get('after_id'),beforeId:url.searchParams.get('before_id'),page:url.searchParams.get('page'),limit:url.searchParams.get('limit'),sessionHeader:new Headers(options.headers).get('X-Koshop-Chat-Session'),accountAuth:new Headers(options.headers).get('Authorization'),pendingProtocol:new Headers(options.headers).get('X-Koshop-Chat-Pending-Protocol'),redirect:options.redirect }
      if(call.action==='context'&&url.searchParams.get('identity_only')==='1'){
        call.expectedBuyerId=new Headers(options.headers).get('X-Koshop-Expected-Buyer-Id')
        verificationCalls.push(call)
        const result=verifyReply?await verifyReply(call):{ok:true,identityVerified:true,buyer:{id:String(auth.user?.id)}}
        const status=result?.fixtureHttpStatus??200
        return {ok:status>=200&&status<300,status,json:async()=>result}
      }
      call.deadlineMs=[...timeouts.values()].at(-1)?.delay
      calls.push(call)
      const sent=typeof call.body==='string'?JSON.parse(call.body):null
      const media=call.action==='upload'?call.body?.get('file'):null
      const type=call.action==='upload'?call.body.get('type'):call.action==='send-card'?sent?.koshopType:'text'
      const message={id:900,sender:'buyer',type,content:call.action==='send'?sent?.content:'synthetic',...(media?{url:'/fixture.png',fileName:media.name,size:media.size}:{}),...(call.action==='send-card'?{card:sent}:{})}
      let data = reply ? await reply(call) : call.action==='messages'?historyPage([]):{ ok: true, message }
      // Current server start receipts confirm the verified account. Fixtures
      // may explicitly exercise missing/wrong receipt fields.
      if(call.action==='start'&&data?.ok===true&&data.session&&!Object.hasOwn(data,'verifiedBuyerId')&&!data.fixtureMissingVerifiedBuyerId)
        data={...data,verifiedBuyerId:sent?.expectedBuyerId??''}
      const status = data?.fixtureHttpStatus ?? 200
      return { ok: status >= 200 && status < 300, status, json: async () => {
        if (data?.fixtureMalformedJson) throw new SyntaxError('synthetic invalid JSON')
        if (data?.fixtureHangingBody) return hangUntilAborted(options.signal)
        return data
      } }
    },
  }
  const component = new Function(...Object.keys(deps), stripTypeScriptTypes(script) +
    '\nreturn { chatTitle, tools, context, loadContext, session, draft, onDraftInput, onCompositionStart:typeof onCompositionStart==="function"?onCompositionStart:()=>{isComposing.value=true}, onCompositionEnd, appendEmoji, isComposing, sendingUpload, sendingCard, sending, messages, status, upload, send, sendCard, picker, choices, openPicker, loadMoreOrderChoices, nextOrderPickerPage, loadingOrderPickerPage, load, loadOlderMessages, hasOlderMessages, getCursor:()=>messageCursor, reconcilePendingRequests, more, emoji, open, show, close, start, uncertainTextSessionNotice, confirmUncertainTextRetry }')(...Object.values(deps))
  function switchAccount(id = 202) {
    auth.user = { id }
    auth.token = 'fixture-token-b'
    onIdentityChange()
  }
  function switchToken(token) {auth.token=token;onIdentityChange()}
  return { ...component, document:deps.document, auth, switchAccount, switchToken, calls, verificationCalls, allocated, cleared, localStorage, sessionStorage, timeouts, intervals,
    advanceSweepClock:ms=>{sweepClock+=ms},tickPoll:()=>{for(const timer of intervals.values())timer.callback()},
    fireTimeout:delay=>{const item=[...timeouts.values()].find(x=>x.delay===delay);assert.ok(item,'expected bounded request timer: '+delay);item.callback()} }
}

test('prepared image from a previous account must never allocate or POST under the next account', async () => {
  const prep = deferred()
  const f = fixture({ compress: () => prep.promise })
  const file = new File(['synthetic original'], 'fixture.png', { type: 'image/png' })
  const running = f.upload({ target: { files: [file], value: 'fixture' } }, 'image')
  f.switchAccount()
  f.more.value = true
  prep.resolve(file)
  await running
  assert.equal(f.session.value.id, 2)
  assert.deepEqual(f.allocated, [])
  assert.deepEqual(f.calls, [])
  assert.equal(f.sendingUpload.value, false)
  assert.equal(f.more.value, true, 'Old upload must not clear the new account panel')
})

test('text awaiting initial session creation must not send previous-account content into new account', async () => {
  const start = deferred()
  const f = fixture({ firstSession: false, reply: call => call.action === 'start' ? start.promise : { ok: true, message: { id: 9 } } })
  f.draft.value = 'synthetic account A draft'
  const running = f.send()
  assert.equal(f.calls[0].action, 'start')
  assert.equal(f.calls[0].queryHash,null)
  assert.equal(f.calls[0].sessionHeader,null)
  f.switchAccount()
  f.draft.value = 'synthetic account B draft'
  start.resolve({ ok: true, session: { id: 1, hash: 'fixture-a' } })
  await running
  assert.equal(f.session.value.id, 2)
  assert.deepEqual(f.allocated, [])
  assert.deepEqual(f.calls.map(x => x.action), ['start'])
  assert.equal(f.draft.value, 'synthetic account B draft')
  assert.equal(f.sending.value, false)
})

test('identity switch clears old draft and composition state', () => {
  const f = fixture()
  f.draft.value = 'synthetic old draft'
  f.isComposing.value = true
  f.switchAccount()
  assert.equal(f.draft.value, '')
  assert.equal(f.isComposing.value, false)
})

test('a delayed reconciliation must not query old pending IDs using the new session', async () => {
  const first = deferred()
  const f = fixture({
    pendingRows: [{ kind: 'text', key: 'a', requestId: 'old-one' }, { kind: 'media', key: 'b', requestId: 'old-two' }],
    reply: call => call.requestId === 'old-one' ? first.promise : { ok: true, status: 'not_found' },
  })
  const running = f.reconcilePendingRequests()
  await waitForDispatch(f,'send-status')
  assert.equal(f.calls[0].chat, '1')
  f.switchAccount()
  first.resolve({ ok: true, status: 'committed', message: { id: 9, content: 'synthetic previous' } })
  await running
  assert.deepEqual(f.calls.map(x => [x.chat, x.requestId]), [['1', 'old-one']])
  assert.deepEqual(f.messages.value, [])
  assert.deepEqual(f.cleared, [])
})

test('normal text and image send still allocate and POST under their own session', async () => {
  const f = fixture()
  f.switchAccount()
  f.draft.value = 'synthetic new draft'
  await f.send()
  const file = new File(['synthetic'], 'fixture.png', { type: 'image/png' })
  await f.upload({ target: { files: [file], value: 'fixture' } }, 'image')
  assert.deepEqual(f.allocated.map(x => [x.chatId, x.kind]), [[2, 'text'], [2, 'media']])
  assert.deepEqual(f.calls.map(x => [x.chat, x.action]), [['2', 'send'], ['2', 'upload']])
  assert.deepEqual(f.calls.map(x=>x.pendingProtocol),['2','2'])
  assert.equal(f.draft.value, '')
  assert.equal(f.cleared.length, 2)
})

test('same-account session replacement during media preparation also prevents an old upload', async () => {
  const prep = deferred()
  const f = fixture({ compress: () => prep.promise })
  const file = new File(['synthetic old session'], 'fixture.png', { type: 'image/png' })
  const running = f.upload({ target: { files: [file], value: 'fixture' } }, 'image')
  f.session.value = { id: 3, hash: 'replacement' }
  prep.resolve(file)
  await running
  assert.deepEqual(f.allocated, [])
  assert.deepEqual(f.calls, [])
})

test('closing the overlay during media preparation prevents a delayed upload', async () => {
  const prep = deferred()
  const f = fixture({ compress: () => prep.promise })
  const file = new File(['synthetic closed overlay'], 'fixture.png', { type: 'image/png' })
  const running = f.upload({ target: { files: [file], value: 'fixture' } }, 'image')
  f.close()
  prep.resolve(file)
  await running
  assert.deepEqual(f.allocated, [])
  assert.deepEqual(f.calls, [])
})


test('concurrent startup and a text send share a single session creation POST', async () => {
  const pending = deferred()
  const f = fixture({ firstSession: false, reply: call =>
    call.action === 'start' ? pending.promise : { ok: true, items: [], message: { id: 950, sender: 'buyer', type: 'text', content: 'fixture text while opening' } } })
  const opening = f.start()
  f.draft.value = 'fixture text while opening'
  const sending = f.send()
  assert.equal(f.calls.filter(x => x.action === 'start').length, 1,
    'Panel initialization and send must not create two server-side chats.')
  pending.resolve({ ok: true, session: { id: 1, hash: 'fixture-a' } })
  await Promise.all([opening, sending])
  assert.equal(f.session.value.id, 1)
  assert.deepEqual(f.allocated.map(x => [x.chatId, x.kind]), [[1, 'text']])
  assert.equal(f.calls.filter(x => x.action === 'send').length, 1)
  assert.equal(f.draft.value, '')
  assert.equal(f.cleared.length, 1)
})

test('failed session creation is released so the same account can retry', async () => {
  let attempts = 0
  const f = fixture({ firstSession: false, reply: call => {
    if (call.action !== 'start') return { ok: true, items: [] }
    if (++attempts === 1) throw new Error('synthetic connection failure')
    return { ok: true, session: { id: 1, hash: 'fixture-a' } }
  } })
  await f.start()
  assert.equal(f.session.value, null)
  await f.start()
  assert.equal(f.session.value.id, 1)
  assert.equal(attempts, 2)
})

test('old account session flight cannot release the next account flight', async () => {
  const old = deferred(), current = deferred()
  let starts = 0
  const f = fixture({ firstSession: false, secondSession: false, reply: call =>
    call.action === 'start' ? (++starts === 1 ? old.promise : current.promise) : { ok: true, items: [] } })
  const before = f.start()
  f.switchAccount()
  const after = f.start()
  old.resolve({ ok: true, session: { id: 1, hash: 'fixture-a' } })
  await before
  const other = f.start()
  assert.equal(starts, 2, 'Old completion must not unlock creation for the new account.')
  current.resolve({ ok: true, session: { id: 2, hash: 'fixture-b' } })
  await Promise.all([after, other])
  assert.equal(f.session.value.id, 2)
})

test('malformed successful HTTP media and card responses retain their pending IDs and do not display success', async () => {
  const f = fixture({ reply: call => {
    if (call.action === 'upload') return { fixtureMalformedJson: true }
    if (call.action === 'send-card') return { ok: 1, message: { id: 900, sender: 'buyer', type: 'product_card', content: 'synthetic' } }
    return { ok: true, status: 'not_found' }
  } })
  const file = new File(['synthetic'], 'fixture.png', { type: 'image/png' })
  await f.upload({ target: { files: [file], value: 'fixture' } }, 'image')
  f.picker.value = 'products'
  await f.sendCard({ id: 7, title: 'synthetic', price: 1 })
  assert.deepEqual(f.allocated.map(x => x.kind), ['media', 'card'])
  assert.deepEqual(f.calls.map(x => x.action), ['upload', 'send-status', 'send-card', 'send-status'])
  assert.deepEqual(f.cleared, [], 'Unknown commit must retain the durable retry ID')
  assert.deepEqual(f.messages.value, [])
  assert.equal(f.picker.value, 'products', 'Unconfirmed card must remain available to retry')
})

test('truthy but invalid text or committed status message cannot clear draft or retry ID', async () => {
  for (const message of ['not a message', {}, { id: true, sender: 'buyer', type: 'text', content: 'synthetic' },
    { id: 1, sender: 'seller', type: 'text', content: 'synthetic' }]) {
    const f = fixture({ reply: call => call.action === 'send-status'
      ? { ok: true, status: 'committed', message }
      : { ok: true, message } })
    f.draft.value = 'synthetic draft'
    await f.send()
    assert.equal(f.draft.value, 'synthetic draft')
    assert.deepEqual(f.cleared, [])
    assert.deepEqual(f.messages.value, [])
  }
})

test('a lost send response with a valid committed buyer status clears only the reconciled request and draft', async () => {
  const f = fixture({ reply: call => call.action === 'send-status'
    ? { ok: true, status: 'committed', message: { id: '91', sender: 'buyer', type: 'text', content: 'synthetic' } }
    : { fixtureMalformedJson: true } })
  f.draft.value = 'synthetic'
  await f.send()
  assert.equal(f.draft.value, '')
  assert.equal(f.cleared.length, 1)
  assert.deepEqual(f.messages.value.map(x => x.id), ['91'])
})

test('a valid card acknowledgement closes its picker and releases only that request', async () => {
  const f = fixture({ reply: () => ({ ok: true, message: { id: 902, sender: 'buyer', type: 'product_card', content: '[商品] synthetic', card:{koshopType:'product_card',productId:7} } }) })
  f.picker.value = 'products'
  await f.sendCard({ id: 7, title: 'synthetic', price: 1 })
  assert.equal(f.calls[0].pendingProtocol,'2')
  assert.equal(f.cleared.length, 1)
  assert.equal(f.picker.value, '')
  assert.equal(f.messages.value.at(-1).id, 902)
})

test('an invalidated old session may be recovered but an uncertain send is never replayed into the new chat', async () => {
  const f=fixture({ reply: call => {
    if (call.action==='send' && call.chat==='1') return { fixtureHttpStatus:403, ok:false, message:'会话无效' }
    if (call.action==='send-status') return { fixtureHttpStatus:403, ok:false, message:'会话无效' }
    if (call.action==='start') return { ok:true, session:{id:3,hash:'replacement'} }
    if (call.action==='send') return { ok:true, message:{id:900,sender:'buyer',type:'text',content:'synthetic draft'} }
    return { ok:true, items:[] }
  } })
  f.draft.value='synthetic draft'
  await f.send()
  assert.equal(f.session.value.id,3)
  assert.deepEqual(f.calls.filter(x=>x.action==='send').map(x=>x.chat),['1'])
  assert.equal(f.calls.filter(x=>x.action==='send-status').every(x=>x.chat==='1'),true)
  assert.equal(f.draft.value,'synthetic draft')
  assert.equal(f.cleared.length,0,'Old uncertain ID must survive session replacement')
  assert.match(f.status.value,/发送结果无法确认/)
  assert.match(f.uncertainTextSessionNotice.value,/发送结果无法确认/)
  await f.start()
  assert.match(f.uncertainTextSessionNotice.value,/发送结果无法确认/,'Polling and context refresh must not dismiss the warning')
  await f.send()
  assert.deepEqual(f.calls.filter(x=>x.action==='send').map(x=>x.chat),['1'],'Ordinary retry blocked until explicit acknowledgement')
  f.confirmUncertainTextRetry()
  assert.deepEqual(f.calls.filter(x=>x.action==='send').map(x=>x.chat),['1'],'Acknowledgement itself must not send')
  await f.send()
  assert.deepEqual(f.calls.filter(x=>x.action==='send').map(x=>x.chat),['1','3'])
  assert.equal(f.cleared.length,1,'Only the new explicit send ID was cleared')
})

test('a generic HTTP forbidden does not trigger chat recreation or automatic replay', async () => {
  const f=fixture({ reply: call=>call.action==='send'
    ? { fixtureHttpStatus:403,ok:false,message:'synthetic forbidden' }
    : { ok:true,status:'not_found' } })
  f.draft.value='synthetic draft'
  await f.send()
  assert.equal(f.session.value.id,1)
  assert.deepEqual(f.calls.filter(x=>['send','start'].includes(x.action)).map(x=>x.action),['send'])
  assert.equal(f.cleared.length,0)
  assert.equal(f.draft.value,'synthetic draft')
})

test('polling replacement while send is in flight never reconciles the old ID in the new chat', async () => {
  const delayed=deferred()
  const f=fixture({reply:call=>call.action==='send'?delayed.promise:{ok:true,status:'not_found'}})
  f.draft.value='synthetic draft'
  const running=f.send()
  await waitForDispatch(f,'send')
  assert.equal(f.calls[0].chat,'1')
  f.session.value={id:3,hash:'replacement'}
  delayed.resolve({fixtureHttpStatus:403,ok:false,message:'会话无效'})
  await running
  assert.deepEqual(f.calls.map(x=>[x.action,x.chat]),[['send','1']])
  assert.equal(f.cleared.length,0)
  assert.equal(f.draft.value,'synthetic draft')
  assert.match(f.status.value,/发送结果无法确认/)
  f.switchAccount()
  assert.equal(f.uncertainTextSessionNotice.value,'','Old account warning does not carry into another account')
})

test('uncertain text warning survives component reload and returning to the same account', async () => {
  const old=fixture({reply:call=>call.action==='send'||call.action==='send-status'
    ? {fixtureHttpStatus:403,ok:false,message:'会话无效'}
    : call.action==='start'?{ok:true,session:{id:3,hash:'replacement'}}:{ok:true,items:[]}})
  old.draft.value='synthetic'
  await old.send()
  const scope='koshop_public_chat:user:101'
  const keys=listPublicChatRetryWarnings(old.localStorage,scope)
  assert.equal(keys.length,1)
  assert.equal(old.localStorage.getItem(keys[0]),'1','Marker must not contain message or session hash')
  const reloaded=fixture({sharedStorage:old.localStorage})
  assert.equal(reloaded.session.value.id,3)
  assert.match(reloaded.uncertainTextSessionNotice.value,/发送结果无法确认/)
  reloaded.draft.value='synthetic'
  await reloaded.send()
  assert.equal(reloaded.calls.length,0)
  reloaded.switchAccount(202)
  assert.equal(reloaded.uncertainTextSessionNotice.value,'')
  reloaded.switchAccount(101)
  assert.match(reloaded.uncertainTextSessionNotice.value,/发送结果无法确认/)
  reloaded.confirmUncertainTextRetry()
  assert.equal(reloaded.calls.length,0,'Acknowledgement does not send')
  assert.equal(listPublicChatRetryWarnings(old.localStorage,scope).length,0)
})

test('confirmation removes only displayed markers, preserving a newer concurrent tab warning', async () => {
  const shared=storage(),scope='koshop_public_chat:user:101'
  recordPublicChatRetryWarning(shared,scope,'observed')
  const view=fixture({sharedStorage:shared})
  assert.match(view.uncertainTextSessionNotice.value,/发送结果无法确认/)
  const newer=recordPublicChatRetryWarning(shared,scope,'newer')
  view.confirmUncertainTextRetry()
  assert.equal(shared.getItem(newer),'1')
  assert.deepEqual(listPublicChatRetryWarnings(shared,scope),[newer])
  assert.match(view.uncertainTextSessionNotice.value,/发送结果无法确认/)
  view.draft.value='synthetic'
  await view.send()
  assert.equal(view.calls.length,0)
  view.confirmUncertainTextRetry()
  await view.send()
  assert.equal(view.calls.filter(x=>x.action==='send').length,1)
})

test('unavailable warning storage blocks a new text request instead of ignoring uncertainty', async () => {
  const shared=storage(),view=fixture({sharedStorage:shared})
  Object.defineProperty(shared,'length',{get(){throw new Error('storage unavailable')}})
  view.draft.value='synthetic'
  await view.send()
  assert.equal(view.calls.length,0)
  assert.match(view.status.value,/无法检查历史发送状态/)
})

test('polling invalidation preserves a warning for an earlier unresolved text before replacing the session', async () => {
  const view=fixture({pendingRows:[{kind:'text',key:'pending',requestId:'old-request'}],reply:call=>{
    if(call.action==='messages'&&call.chat==='1')return {fixtureHttpStatus:403,ok:false,message:'会话无效'}
    if(call.action==='start')return {ok:true,session:{id:3,hash:'replacement'}}
    return {ok:true,items:[]}
  }})
  await view.start()
  assert.equal(view.session.value.id,3)
  assert.equal(listPublicChatRetryWarnings(view.localStorage,'koshop_public_chat:user:101').length,1)
  assert.match(view.uncertainTextSessionNotice.value,/发送结果无法确认/)
  assert.equal(view.calls.filter(x=>x.action==='send').length,0)
})

test('warning is durable before asynchronous replacement finishes, including close or reload', async () => {
  const replacement=deferred(), started=deferred()
  const old=fixture({reply:call=>{
    if(call.action==='send'||call.action==='send-status')return {fixtureHttpStatus:403,ok:false,message:'会话无效'}
    if(call.action==='start'){started.resolve();return replacement.promise}
    return {ok:true,items:[]}
  }})
  old.draft.value='synthetic'
  const sending=old.send()
  await started.promise
  assert.equal(listPublicChatRetryWarnings(old.localStorage,'koshop_public_chat:user:101').length,1)
  old.close()
  const reload=fixture({sharedStorage:old.localStorage,firstSession:false})
  assert.match(reload.uncertainTextSessionNotice.value,/发送结果无法确认/)
  replacement.resolve({ok:true,session:{id:3,hash:'replacement'}})
  await sending
  assert.equal(old.calls.filter(x=>x.action==='send').length,1)
})

test('failed warning write preserves account-scoped in-memory protection while the component lives', async () => {
  const shared=storage(),original=shared.setItem
  shared.setItem=(key,value)=>{if(key.includes(':uncertain-text-retry:'))throw new Error('synthetic full storage');original(key,value)}
  const view=fixture({sharedStorage:shared,reply:call=>call.action==='send'||call.action==='send-status'
    ?{fixtureHttpStatus:403,ok:false,message:'会话无效'}:call.action==='start'
      ?{ok:true,session:{id:3,hash:'replacement'}}:{ok:true,items:[]}})
  view.draft.value='synthetic'
  await view.send()
  assert.match(view.uncertainTextSessionNotice.value,/发送结果无法确认/)
  view.switchAccount(202)
  assert.equal(view.uncertainTextSessionNotice.value,'')
  view.switchAccount(101)
  assert.match(view.uncertainTextSessionNotice.value,/发送结果无法确认/)
  view.draft.value='synthetic'
  await view.send()
  assert.equal(view.calls.filter(x=>x.action==='send').length,1)
})

function hangUntilAborted(signal) {
  return new Promise((_resolve,reject)=>{
    if(signal.aborted)reject(new DOMException('aborted','AbortError'))
    else signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true})
  })
}

test('hanging buyer text response is bounded and never clears the draft or pending ID', async () => {
  const view=fixture({reply:call=>call.action==='send'?hangUntilAborted(call.signal):{ok:true,status:'not_found'}})
  view.draft.value='synthetic'
  const sending=view.send()
  await waitForDispatch(view,'send')
  view.fireTimeout(15000)
  await sending
  assert.equal(view.sending.value,false)
  assert.equal(view.draft.value,'synthetic')
  assert.equal(view.cleared.length,0)
  assert.equal(view.calls[0].signal.aborted,true)
  assert.equal(view.timeouts.size,0)
})

test('status reconciliation has its own deadline even when response body stalls', async () => {
  const view=fixture({pendingRows:[{kind:'text',key:'old',requestId:'old-id'}],reply:()=>({fixtureHangingBody:true})})
  const pending=view.reconcilePendingRequests()
  await new Promise(setImmediate)
  view.fireTimeout(5000)
  await pending
  assert.equal(view.cleared.length,0)
  assert.equal(view.calls[0].signal.aborted,true)
  assert.equal(view.timeouts.size,0)
})

test('media upload has a longer independent timeout, preserves its pending ID and releases upload state', async () => {
  const entered=deferred()
  const view=fixture({reply:call=>{
    if(call.action==='upload'){entered.resolve();return hangUntilAborted(call.signal)}
    return {ok:true,status:'not_found'}
  }})
  const file=new File(['synthetic'],'fixture.png',{type:'image/png'})
  const uploading=view.upload({target:{files:[file],value:'fixture'}},'image')
  await entered.promise
  view.fireTimeout(90000)
  await uploading
  assert.equal(view.sendingUpload.value,false)
  assert.equal(view.cleared.length,0)
  assert.equal(view.calls[0].signal.aborted,true)
  assert.equal(view.timeouts.size,0)
})

test('identity changes abort the request-local controller without a timeout or new-account mutation', async () => {
  const view=fixture({reply:call=>hangUntilAborted(call.signal)})
  view.draft.value='old'
  const sending=view.send()
  await waitForDispatch(view,'send')
  view.switchAccount(202)
  view.draft.value='new'
  await sending
  assert.equal(view.calls[0].signal.aborted,true)
  assert.deepEqual(view.calls.map(x=>x.chat),['1'])
  assert.equal(view.draft.value,'new')
  assert.equal(view.timeouts.size,0)
})

test('successful request releases its deadline and detaches its identity abort listener', async () => {
  const view=fixture()
  view.draft.value='synthetic'
  await view.send()
  assert.equal(view.timeouts.size,0)
  assert.equal(view.draft.value,'')
  const signal=view.calls[0].signal
  assert.equal(signal.aborted,false)
  view.switchAccount(202)
  assert.equal(signal.aborted,false,'Completed request is no longer subscribed to identity aborts')
})

test('a different text, card or media result cannot confirm the buyer pending action',async()=>{
 const text={id:1,sender:'buyer',type:'text',content:'different'}
 const card={id:2,sender:'buyer',type:'product_card',content:'fixture',card:{koshopType:'product_card',productId:99}}
 const media={id:3,sender:'buyer',type:'image',content:'图片',url:'/fixture.png',fileName:'fixture.png',size:999}
 const f=fixture({reply:call=>({ok:true,...(call.action==='send-status'?{status:'committed'}:{}),message:text})})
 f.draft.value='original';await f.send()
 assert.equal(f.draft.value,'original');assert.equal(f.cleared.length,0);assert.equal(f.messages.value.length,0)
 const g=fixture({reply:call=>({ok:true,...(call.action==='send-status'?{status:'committed'}:{}),message:card})})
 g.picker.value='products';await g.sendCard({id:7,title:'fixture'})
 assert.equal(g.picker.value,'products');assert.equal(g.cleared.length,0);assert.equal(g.messages.value.length,0)
 const h=fixture({reply:call=>({ok:true,...(call.action==='send-status'?{status:'committed'}:{}),message:media})})
 await h.upload({target:{files:[new File(['small fixture'],'fixture.png',{type:'image/png'})],value:'fixture'}},'image')
 assert.equal(h.cleared.length,0);assert.equal(h.messages.value.length,0)
})
test('startup reconciliation rejects status from a different action',async()=>{
 const f=fixture({pendingRows:[{kind:'text',key:'old',requestId:'old-request'}],reply:()=>({ok:true,status:'committed',message:{id:1,sender:'buyer',type:'image',content:'图片',fileName:'fixture.png',size:12,url:'/fixture.png'}})})
 await f.reconcilePendingRequests()
 assert.deepEqual(f.cleared,[]);assert.deepEqual(f.messages.value,[])
})

test('buyer session credential stays out of URL and is bound to captured account and request',async()=>{
 const f=fixture()
 f.draft.value='synthetic'
 await f.send()
 const a=f.calls.find(x=>x.action==='send')
 assert.equal(a.chat,'1')
 assert.equal(a.queryHash,null)
 assert.equal(a.sessionHeader,'fixture-a')
 assert.equal(a.accountAuth,'Bearer fixture-token-a')
 assert.equal(a.redirect,'error')
 f.switchAccount()
 f.draft.value='second synthetic'
 await f.send()
 const b=f.calls.filter(x=>x.action==='send').at(-1)
 assert.equal(b.chat,'2')
 assert.equal(b.queryHash,null)
 assert.equal(b.sessionHeader,'fixture-b')
 assert.equal(b.accountAuth,'Bearer fixture-token-b')
})


test('latest card picker request owns its list even when earlier response resolves last',async()=>{
  const first=deferred()
  const f=fixture({reply:call=>call.action==='products'?first.promise:{ok:true,items:[{id:21,orderNo:'KS-21',amount:'1.00'}],page:1,nextPage:null}})
  const old=f.openPicker('products')
  await f.openPicker('orders')
  assert.equal(f.picker.value,'orders')
  first.resolve({ok:true,items:[{id:7,title:'old product'}]})
  await old
  assert.equal(f.picker.value,'orders')
  assert.deepEqual(f.choices.value.map(x=>x.id),[21])
})

test('an earlier failed card picker cannot clear a newer successful picker',async()=>{
  const first=deferred()
  const f=fixture({reply:call=>call.action==='products'?first.promise:{ok:true,items:[{id:21,orderNo:'KS-21'}],page:1,nextPage:null}})
  const old=f.openPicker('products')
  await f.openPicker('orders')
  first.resolve({ok:false,fixtureHttpStatus:502,message:'old failure'})
  await old
  assert.equal(f.picker.value,'orders')
  assert.deepEqual(f.choices.value.map(x=>x.id),[21])
})

test('old card completion preserves newer picker while merging the committed same-session message',async()=>{
  const send=deferred()
  const f=fixture({reply:call=>call.action==='send-card'?send.promise:call.action==='products'?{ok:true,items:[{id:7,title:'fixture',price:'1.00'}]}:{ok:true,items:[{id:21,orderNo:'KS-21',amount:'1.00'}],page:1,nextPage:null}})
  await f.openPicker('products')
  const running=f.sendCard(f.choices.value[0])
  await waitForDispatch(f,'send-card')
  await f.openPicker('orders')
  send.resolve({ok:true,message:{id:900,sender:'buyer',type:'product_card',content:'fixture',card:{koshopType:'product_card',productId:7}}})
  await running
  assert.equal(f.messages.value.length,1)
  assert.equal(f.picker.value,'orders')
  assert.deepEqual(f.choices.value.map(x=>x.id),[21])
})

test('closing or changing identity invalidates a pending card picker',async()=>{
  const first=deferred()
  const f=fixture({reply:()=>first.promise})
  const running=f.openPicker('products')
  f.switchAccount()
  first.resolve({ok:true,items:[{id:7,title:'old account'}]})
  await running
  assert.equal(f.picker.value,'')
  assert.deepEqual(f.choices.value,[])
})


test('malformed picker list and stale click do not reveal or send another item',async()=>{
  const f=fixture({reply:call=>call.action==='orders'?{ok:true,items:[null]}:{ok:true,items:[{id:7,title:'fixture'}]}})
  await f.openPicker('products')
  const stale=f.choices.value[0]
  await f.openPicker('orders')
  assert.equal(f.picker.value,'')
  assert.deepEqual(f.choices.value,[])
  await f.sendCard(stale)
  assert.deepEqual(f.allocated,[])
})

test('closing overlay discards old picker and delayed response',async()=>{
  const late=deferred()
  const f=fixture({reply:call=>call.action==='orders'?late.promise:{ok:true,items:[{id:7,title:'fixture'}]}})
  await f.openPicker('products')
  const running=f.openPicker('orders')
  f.close()
  late.resolve({ok:true,items:[{id:21,orderNo:'KS-21'}],page:1,nextPage:null})
  await running
  assert.equal(f.picker.value,'')
  assert.deepEqual(f.choices.value,[])
})

function historyPage(ids,hasOlder=false,hasMore=false){
 const items=ids.map(id=>({id,sender:'seller',type:'text',content:'fixture-'+id}))
 return {ok:true,items,pagination:{hasOlder,hasMore,nextBeforeId:items[0]?.id??null,nextAfterId:items.at(-1)?.id??0}}
}

test('local buyer send acknowledgement must not jump the unread polling cursor over seller messages',async()=>{
 const f=fixture({reply:call=>call.action==='messages'
   ? call.afterId===null?historyPage([10]):historyPage([11,12,13])
   : {ok:true,message:{id:13,sender:'buyer',type:'text',content:'fixture buyer'}}})
 await f.load()
 assert.equal(f.getCursor(),10)
 f.draft.value='fixture buyer'
 await f.send()
 assert.equal(f.getCursor(),10)
 await f.load()
 assert.equal(f.calls.filter(x=>x.action==='messages').at(-1).afterId,'10')
 assert.deepEqual(f.messages.value.map(x=>x.id),[10,11,12,13])
 assert.equal(f.getCursor(),13)
})

test('malformed initial page does not become empty successful history or change initial request',async()=>{
 let polls=0
 const f=fixture({reply:call=>call.action==='messages'?(++polls===1?{ok:true,items:null,pagination:{}}:historyPage([42])):{ok:true}})
 await f.load()
 assert.match(f.status.value,/失败/)
 assert.equal(f.getCursor(),0)
 await f.load()
 assert.equal(f.calls.filter(x=>x.action==='messages').at(-1).afterId,null)
 assert.equal(f.getCursor(),42)
})

test('malformed older pagination preserves current history and older availability',async()=>{
 const initial=Array.from({length:50},(_,i)=>100+i)
 const f=fixture({reply:call=>call.beforeId===null?historyPage(initial,true):historyPage([99],true)})
 await f.load()
 assert.equal(f.hasOlderMessages.value,true)
 await f.loadOlderMessages()
 assert.equal(f.hasOlderMessages.value,true)
 assert.deepEqual(f.messages.value.map(x=>x.id),initial)
 assert.match(f.status.value,/分页返回异常/)
})


test('catch-up pages advance only their own boundary when a higher local acknowledgement is visible',async()=>{
 const f=fixture({reply:call=>{
  if(call.action!=='messages')return {ok:true,message:{id:220,sender:'buyer',type:'text',content:'fixture buyer'}}
  if(call.afterId===null)return historyPage([10])
  const after=Number(call.afterId),last=Math.min(after+100,220)
  return historyPage(Array.from({length:last-after},(_,i)=>after+i+1),false,last<220)
 }})
 await f.load();f.draft.value='fixture buyer';await f.send()
 await f.load();await new Promise(setImmediate)
 assert.deepEqual(f.calls.filter(x=>x.action==='messages').map(x=>x.afterId),[null,'10','110','210'])
 assert.equal(f.getCursor(),220)
 assert.equal(f.messages.value.length,211)
})

test('new account can load history before an earlier account response settles',async()=>{
 const old=deferred()
 const f=fixture({reply:call=>call.chat==='1'?old.promise:historyPage([42])})
 const pending=f.load()
 f.switchAccount()
 await f.load()
 assert.equal(f.getCursor(),42)
 old.resolve(historyPage([10]));await pending
 assert.deepEqual(f.messages.value.map(x=>x.id),[42])
 assert.equal(f.getCursor(),42)
})

test('initial history snapshot cannot erase a concurrent committed local acknowledgement',async()=>{
 const first=deferred()
 const f=fixture({reply:call=>call.action==='messages'?first.promise:{ok:true,message:{id:13,sender:'buyer',type:'text',content:'fixture buyer'}}})
 const pending=f.load();f.draft.value='fixture buyer';await f.send()
 first.resolve(historyPage([10]));await pending
 assert.deepEqual(f.messages.value.map(x=>x.id),[10,13])
 assert.equal(f.getCursor(),10)
})


test('reconciled old committed message cannot jump backward pagination past unseen history',async()=>{
 const f=fixture({pendingRows:[{kind:'text',key:'old',requestId:'old-request'}],reply:call=>{
  if(call.action==='send-status')return {ok:true,status:'committed',message:{id:20,sender:'buyer',type:'text',content:'older confirmed'}}
  if(call.beforeId===null)return historyPage(Array.from({length:50},(_,i)=>100+i),true)
  if(call.beforeId==='100')return historyPage(Array.from({length:50},(_,i)=>50+i),true)
  if(call.beforeId==='50')return historyPage([21,22,23,24,25],false)
  return historyPage([])
 }})
 await f.load();await f.reconcilePendingRequests()
 assert.equal(f.messages.value[0].id,20)
 await f.loadOlderMessages();await f.loadOlderMessages()
 assert.deepEqual(f.calls.filter(x=>x.action==='messages').map(x=>x.beforeId),[null,'100','50'])
 assert.ok(f.messages.value.some(x=>x.id===99))
 assert.ok(f.messages.value.some(x=>x.id===21))
 assert.equal(f.hasOlderMessages.value,false)
})


test('start and stored session identities reject malformed IDs or credentials before issuing further requests',async()=>{
 const bad=[{id:true,hash:'fixture'},{id:1.5,hash:'fixture'},{id:'01',hash:'fixture'},{id:'1\n',hash:'fixture'},
   {id:'9007199254740993',hash:'fixture'},{id:9007199254740992,hash:'fixture'},
   {id:[1],hash:'fixture'},{id:1,hash:{value:'fixture'}},{id:1,hash:'x y'},
   {id:1,hash:'x,y'},{id:1,hash:'x\n'},{id:1,hash:'x'.repeat(129)}]
 for(const value of bad){
   const st=storage()
   st.setItem('koshop_public_chat:user:101',JSON.stringify(value))
   const f=fixture({firstSession:false,sharedStorage:st,reply:()=>({ok:true,session:value})})
   assert.equal(f.session.value,null,'invalid stored identity must not become a request key')
   await f.start()
   assert.equal(f.session.value,null,'invalid start response must not become a session')
   assert.deepEqual(f.calls.map(x=>x.action),['start'])
   assert.equal(f.calls[0].redirect,'error')
   assert.equal(f.calls[0].sessionHeader,null)
   assert.equal(f.calls[0].queryHash,null)
 }
})

test('canonical legacy string ID normalizes to numeric identity and start never follows redirects',async()=>{
 const f=fixture({firstSession:false,reply:call=>call.action==='start'
   ?{ok:true,session:{id:'123',hash:'fixture-a',irrelevant:'not stored'}}
   :call.action==='messages'?historyPage([]):{ok:true,items:[]}})
 await f.start()
 assert.deepEqual(f.session.value,{id:123,hash:'fixture-a'})
 assert.deepEqual(JSON.parse(f.localStorage.getItem('koshop_public_chat:user:101')),{id:123,hash:'fixture-a'})
 assert.equal(f.calls[0].redirect,'error')
 assert.equal(f.calls[0].accountAuth,'Bearer fixture-token-a')
 assert.equal(f.calls[0].sessionHeader,null)
 for(const call of f.calls.slice(1)) {
   assert.equal(call.chat,'123');assert.equal(call.sessionHeader,'fixture-a');assert.equal(call.redirect,'error')
 }
})


test('buyer order picker follows raw page boundaries even when authorization filters a whole page',async()=>{
 const f=fixture({reply:call=>{
   if(call.action!=='orders')return {ok:true,items:[]}
   if(call.page==='1')return {ok:true,page:1,nextPage:2,items:[{id:'101',orderNo:'A',amount:'1.00'}]}
   if(call.page==='2')return {ok:true,page:2,nextPage:3,items:[]}
   return {ok:true,page:3,nextPage:null,items:[{id:'101',orderNo:'A',amount:'1.00'},{id:'102',orderNo:'B',amount:'2.00'}]}
 }})
 await f.openPicker('orders')
 assert.equal(f.nextOrderPickerPage.value,2)
 await f.loadMoreOrderChoices()
 assert.equal(f.nextOrderPickerPage.value,3)
 assert.deepEqual(f.choices.value.map(x=>x.id),['101'])
 await f.loadMoreOrderChoices()
 assert.equal(f.nextOrderPickerPage.value,null)
 assert.deepEqual(f.choices.value.map(x=>x.id),['101','102'])
 assert.deepEqual(f.calls.filter(x=>x.action==='orders').map(x=>x.page),['1','2','3'])
})

test('buyer order picker load more is single-flight and a changed picker discards obsolete rows',async()=>{
 const pending=deferred()
 const f=fixture({reply:call=>call.action==='products'?{ok:true,items:[{id:8,title:'new product'}]}
   :call.page==='1'?{ok:true,page:1,nextPage:2,items:[{id:'101',orderNo:'A'}]}:pending.promise})
 await f.openPicker('orders')
 const first=f.loadMoreOrderChoices()
 await f.loadMoreOrderChoices()
 assert.equal(f.calls.filter(x=>x.action==='orders'&&x.page==='2').length,1)
 assert.equal(f.loadingOrderPickerPage.value,true)
 await f.openPicker('products')
 pending.resolve({ok:true,page:2,nextPage:null,items:[{id:'102',orderNo:'obsolete'}]})
 await first
 assert.equal(f.picker.value,'products')
 assert.deepEqual(f.choices.value.map(x=>x.id),[8])
 assert.equal(f.nextOrderPickerPage.value,null)
 assert.equal(f.loadingOrderPickerPage.value,false)
})

test('malformed buyer order page preserves previous choices and retry boundary',async()=>{
 let retry=0
 const f=fixture({reply:call=>call.page==='1'?{ok:true,page:1,nextPage:2,items:[{id:'101'}]}
   :++retry===1?{ok:true,page:2,nextPage:4,items:[{id:'102'}]}:{ok:true,page:2,nextPage:null,items:[{id:'102'}]}})
 await f.openPicker('orders');await f.loadMoreOrderChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['101'])
 assert.equal(f.nextOrderPickerPage.value,2)
 assert.match(f.status.value,/分页返回异常/)
 await f.loadMoreOrderChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['101','102'])
 assert.equal(f.nextOrderPickerPage.value,null)
})

test('buyer order entry is not hidden by sparse legacy summary or unavailable context',async()=>{
 const f=fixture({reply:call=>{
   if(call.action==='context')return {ok:true,buyer:{id:'101'},hasOrders:false,orderCount:0}
   if(call.action==='orders'&&call.page==='1')return {ok:true,page:1,nextPage:2,items:[]}
   if(call.action==='orders'&&call.page==='2')return {ok:true,page:2,nextPage:null,items:[{id:'900',orderNo:'owned'}]}
   return {ok:true,items:[]}
 }})
 await f.loadContext()
 assert.equal(f.context.value.hasOrders,false)
 assert.ok(f.tools.value.some(tool=>tool.name==='订单'),'A bounded summary cannot hide an authenticated buyer order picker')
 await f.openPicker('orders')
 assert.equal(f.nextOrderPickerPage.value,2)
 assert.deepEqual(f.choices.value,[])
 await f.loadMoreOrderChoices()
 assert.deepEqual(f.choices.value.map(x=>x.id),['900'])
 const unavailable=fixture({reply:()=>({ok:false,fixtureHttpStatus:503,message:'fixture unavailable'})})
 await unavailable.loadContext()
 assert.deepEqual(unavailable.context.value,{})
 assert.ok(unavailable.tools.value.some(tool=>tool.name==='订单'))
 f.auth.isAuthenticated=false;f.auth.user=null
 f.context.value={hasOrders:true}
 assert.ok(!f.tools.value.some(tool=>tool.name==='订单'),'Stale summary must not expose the order entry to guests')
 const calls=f.calls.length
 await f.openPicker('orders')
 assert.equal(f.calls.length,calls,'Guest cannot issue a picker request')
})

test('new buyer upload is not held by old account compression or cleared by its finally',async()=>{
 const oldPrep=deferred(),newPrep=deferred()
 const f=fixture({compress:file=>file.name==='old.png'?oldPrep.promise:newPrep.promise})
 const oldFile=new File(['old'],'old.png',{type:'image/png'})
 const newFile=new File(['new'],'new.png',{type:'image/png'})
 const el={files:[oldFile],value:'old'}
 const old=f.upload({target:el},'image')
 assert.equal(f.sendingUpload.value,true)
 f.switchAccount()
 assert.equal(f.sendingUpload.value,false,'New account cannot be held by old compression')
 el.files=[newFile];el.value='new'
 const fresh=f.upload({target:el},'image')
 assert.equal(f.sendingUpload.value,true)
 oldPrep.resolve(oldFile);await old
 assert.equal(f.sendingUpload.value,true,'Old finally cannot release newer upload')
 assert.equal(f.calls.filter(c=>c.action==='upload').length,0)
 newPrep.resolve(newFile);await fresh
 assert.equal(f.sendingUpload.value,false)
 assert.deepEqual(f.calls.filter(c=>c.action==='upload').map(c=>c.chat),['2'])
})

test('new buyer text send owns its pending state after account transition',async()=>{
 const oldReply=deferred(),newReply=deferred(),oldStarted=deferred(),newStarted=deferred()
 const f=fixture({reply:call=>{
   if(call.action!=='send')return {ok:true,items:[]}
   if(call.chat==='1'){oldStarted.resolve();return oldReply.promise}
   newStarted.resolve();return newReply.promise
 }})
 f.draft.value='old account';const old=f.send();await oldStarted.promise
 f.switchAccount()
 assert.equal(f.sending.value,false,'Account switch releases old send UI ownership')
 f.draft.value='new account';const fresh=f.send();await newStarted.promise
 assert.equal(f.sending.value,true)
 oldReply.resolve({ok:true,message:{id:101,sender:'buyer',type:'text',content:'old account'}});await old
 assert.equal(f.sending.value,true,'Old finally cannot release newly dispatched text')
 assert.equal(f.draft.value,'new account')
 newReply.resolve({ok:true,message:{id:102,sender:'buyer',type:'text',content:'new account'}});await fresh
 assert.equal(f.sending.value,false)
 assert.equal(f.draft.value,'')
})

test('new buyer card send owns its busy state when old reply settles late',async()=>{
 const oldReply=deferred(),newReply=deferred(),oldStarted=deferred(),newStarted=deferred()
 const f=fixture({reply:call=>{
   if(call.action==='products')return {ok:true,items:[{id:7,title:'fixture',price:'1.00'}]}
   if(call.action!=='send-card')return {ok:true,items:[]}
   if(call.chat==='1'){oldStarted.resolve();return oldReply.promise}
   newStarted.resolve();return newReply.promise
 }})
 await f.openPicker('products')
 const old=f.sendCard(f.choices.value[0]);await oldStarted.promise
 f.switchAccount()
 assert.equal(f.sendingCard.value,false)
 await f.openPicker('products')
 const fresh=f.sendCard(f.choices.value[0]);await newStarted.promise
 oldReply.resolve({ok:true,message:{id:102,sender:'buyer',type:'product_card',content:'fixture',card:{koshopType:'product_card',productId:7}}});await old
 assert.equal(f.sendingCard.value,true,'Old card finally cannot release new operation')
 assert.equal(f.picker.value,'products')
 newReply.resolve({ok:true,message:{id:103,sender:'buyer',type:'product_card',content:'fixture',card:{koshopType:'product_card',productId:7}}});await fresh
 assert.equal(f.sendingCard.value,false)
})

test('legacy protocol rejection preserves durable request and shows refresh instruction',async()=>{
 const f=fixture({reply:()=>({ok:false,fixtureHttpStatus:426,message:'客服页面已升级，请刷新页面后继续发送。'})})
 f.draft.value='fixture'
 await f.send()
 assert.equal(f.calls[0].pendingProtocol,'2')
 assert.equal(f.calls.length,1,'No automatic second mutation')
 assert.equal(f.cleared.length,0)
 assert.equal(f.draft.value,'fixture')
 assert.match(f.status.value,/刷新页面/)
})


test('media preparation timeout releases buyer upload without allocating or issuing a request', async()=>{
 let preparationSignal
 const f=fixture({compress:async(_file,signal)=>{preparationSignal=signal;throw new DOMException('媒体准备超时，本次文件尚未提交','TimeoutError')}})
 const input={files:[new File(['fixture'],'fixture.png',{type:'image/png'})],value:'selected'}
 await f.upload({target:input},'image')
 assert.ok(preparationSignal instanceof AbortSignal)
 assert.equal(f.sendingUpload.value,false)
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 assert.match(f.status.value,/本次文件尚未提交/)
})

test('closing the buyer chat aborts the original media-preparation signal',async()=>{
 let signal
 const f=fixture({compress:(_file,s)=>{signal=s;return hangUntilAborted(s)}})
 const running=f.upload({target:{files:[new File(['fixture'],'fixture.png',{type:'image/png'})],value:'selected'}},'image')
 assert.ok(signal)
 f.close()
 await running
 assert.equal(signal.aborted,true)
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 assert.equal(f.sendingUpload.value,false)
})


test('source hashing failure never allocates a buyer upload request',async()=>{
 const f=fixture({hash:async()=>{throw new DOMException('文件校验超时，本次文件尚未提交','TimeoutError')}})
 const input={files:[new File(['fixture'],'fixture.png',{type:'image/png'})],value:'selected'}
 await f.upload({target:input},'image')
 assert.equal(f.sendingUpload.value,false)
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 assert.match(f.status.value,/本次文件尚未提交/)
})

test('account replacement during source hash cancels the old upload before allocation',async()=>{
 const entered=deferred()
 let originalSignal
 const f=fixture({hash:(file,signal)=>{
  if(file.name==='old.png'){originalSignal=signal;entered.resolve();return hangUntilAborted(signal)}
  return fixtureHash(file,signal)
 }})
 const old=f.upload({target:{files:[new File(['old'],'old.png',{type:'image/png'})],value:'old'}},'image')
 await entered.promise
 f.switchAccount()
 await old
 assert.equal(originalSignal.aborted,true)
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 await f.upload({target:{files:[new File(['new'],'new.png',{type:'image/png'})],value:'new'}},'image')
 assert.deepEqual(f.calls.filter(c=>c.action==='upload').map(c=>c.chat),['2'])
 assert.equal(f.allocated.length,1)
 assert.equal(f.allocated[0].payload.sourceFileHash,await fixtureHash(new Blob(['new'])))
})

test('closing while the source file read stalls promptly settles the upload',async()=>{
 const readEntered=deferred(), readResult=deferred()
 const file=new File(['fixture'],'fixture.png',{type:'image/png'})
 file.arrayBuffer=()=>{readEntered.resolve();return readResult.promise}
 const f=fixture()
 const uploading=f.upload({target:{files:[file],value:'selected'}},'image')
 await readEntered.promise
 f.close()
 try{
  assert.equal(await Promise.race([uploading.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]),true,
   'Closing must not wait for the stalled file read')
  assert.deepEqual(f.calls,[])
  assert.deepEqual(f.allocated,[])
 }finally{
  readResult.resolve(new TextEncoder().encode('fixture').buffer)
  await uploading
 }
})


test('authenticated account with unresolved or invalid profile never reads guest chat or allocates requests',async()=>{
 const f=fixture()
 f.sessionStorage.setItem('koshop_public_chat:guest',JSON.stringify({id:91,hash:'guest-fixture-secret'}))
 for(const invalid of [null,true,'01','0','18446744073709551616',Number.MAX_SAFE_INTEGER+1]){
  f.switchAccount(invalid)
  assert.equal(f.session.value,null,'Missing or noncanonical profile cannot restore guest session')
  await f.start()
  f.draft.value='fixture text';await f.send()
  await f.openPicker('orders');await f.loadContext()
  await f.reconcilePendingRequests()
  assert.equal(f.calls.length+f.verificationCalls.length,0,'No guest credential or authenticated request before profile resolves')
  assert.deepEqual(f.allocated,[])
  assert.match(f.status.value,/身份尚未确认/)
  assert.equal(JSON.parse(f.sessionStorage.getItem('koshop_public_chat:guest')).id,91,'Guest session retained untouched')
 }
 f.switchAccount(202)
 assert.equal(f.session.value.id,2)
 await f.loadContext()
 assert.equal(f.calls[0].chat,'2')
 assert.equal(f.calls[0].sessionHeader,'fixture-b')
 assert.equal(f.calls[0].accountAuth,'Bearer fixture-token-b')
})

test('authenticated storage with missing profile at mount cannot load a guest chat',async()=>{
 const f=fixture({initialBuyerId:null,guestSession:{id:91,hash:'guest-fixture-secret'}})
 assert.equal(f.session.value,null)
 await f.start()
 await f.loadContext()
 assert.equal(f.calls.length,0)
 assert.match(f.status.value,/身份尚未确认/)
})


test('confirmed buyer/chat identity mismatch hides context and blocks history or sends without deleting session',async()=>{
 let denied=true
 const f=fixture({reply:call=>{
  if(call.action==='context')return denied?{ok:false,fixtureHttpStatus:403,code:'CHAT_IDENTITY_MISMATCH',message:'fixture denied'}:{ok:true,buyer:{id:'101'}}
  if(call.action==='messages')return historyPage([])
  return {ok:true}
 }})
 f.messages.value=[{id:10,sender:'seller',type:'text',content:'private synthetic fixture'}]
 await f.start()
 assert.deepEqual(f.calls.map(c=>c.action),['context'])
 assert.deepEqual(f.messages.value,[])
 assert.equal(f.session.value.id,1)
 assert.equal(JSON.parse(f.localStorage.getItem('koshop_public_chat:user:101')).id,1)
 f.draft.value='do not send';await f.send()
 await f.openPicker('orders');await f.load();await f.reconcilePendingRequests()
 assert.deepEqual(f.calls.map(c=>c.action),['context'])
 assert.deepEqual(f.allocated,[])
 assert.match(f.status.value,/身份与客服会话不匹配/)
 denied=false
 await f.start()
 assert.ok(f.calls.some(c=>c.action==='messages'),'Verified matching buyer may resume same saved chat')
})

test('successful context with different verified buyer ID blocks stale local profile before history',async()=>{
 const f=fixture({reply:call=>call.action==='context'?{ok:true,buyer:{id:'202'},product:{title:'other account fixture'}}:historyPage([])})
 await f.start()
 assert.deepEqual(f.calls.map(c=>c.action),['context'])
 assert.deepEqual(f.context.value,{})
 assert.equal(f.session.value.id,1)
 assert.match(f.status.value,/身份与客服会话不匹配/)
})

test('temporary context outage is not a confirmed identity mismatch',async()=>{
 const f=fixture({reply:call=>call.action==='context'?{ok:false,fixtureHttpStatus:503,message:'fixture unavailable'}:historyPage([])})
 await f.start()
 assert.ok(f.calls.some(c=>c.action==='messages'),'Temporary context failure retains existing authorized session history behavior')
 assert.equal(f.session.value.id,1)
})

test('late mismatch from prior buyer cannot quarantine the current account',async()=>{
 const old=deferred()
 const f=fixture({reply:call=>{
  if(call.action==='context'&&call.chat==='1')return old.promise
  if(call.action==='context')return {ok:true,buyer:{id:'202'}}
  return historyPage([])
 }})
 const pending=f.loadContext()
 f.switchAccount(202)
 await f.loadContext()
 old.resolve({ok:false,fixtureHttpStatus:403,code:'CHAT_IDENTITY_MISMATCH'})
 await pending
 assert.equal(f.session.value.id,2)
 assert.equal(f.context.value.buyer.id,'202')
 await f.load()
 assert.ok(f.calls.some(c=>c.chat==='2'&&c.action==='messages'))
})


test('authenticated chat waits for one coalesced lightweight identity gate before history and pending allocation',async()=>{
 const gate=deferred()
 const f=fixture({verifyReply:()=>gate.promise})
 const loading=f.load();f.draft.value='verified text';const sending=f.send()
 assert.equal(f.verificationCalls.length,1)
 assert.equal(f.verificationCalls[0].expectedBuyerId,'101')
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 gate.resolve({ok:true,identityVerified:true,buyer:{id:'101'}})
 await Promise.all([loading,sending])
 assert.equal(f.verificationCalls.length,1)
 assert.ok(f.calls.some(c=>c.action==='messages'))
 assert.ok(f.calls.some(c=>c.action==='send'))
 assert.equal(f.allocated.length,1)
})

test('temporary identity gate failure preserves saved session but blocks initial history and sends',async()=>{
 let available=false
 const f=fixture({verifyReply:()=>available?{ok:true,identityVerified:true,buyer:{id:'101'}}:{ok:false,fixtureHttpStatus:503,message:'fixture unavailable'}})
 await f.start()
 f.draft.value='do not submit';await f.send()
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 assert.equal(f.session.value.id,1)
 assert.equal(JSON.parse(f.localStorage.getItem('koshop_public_chat:user:101')).id,1)
 available=true
 await f.start()
 assert.ok(f.calls.some(c=>c.action==='messages'))
})

test('valid-looking profile cannot read or send with a different verified token account',async()=>{
 const f=fixture({verifyReply:()=>({ok:true,identityVerified:true,buyer:{id:'202'}})})
 await f.start()
 f.draft.value='do not submit';await f.send()
 assert.deepEqual(f.calls,[])
 assert.deepEqual(f.allocated,[])
 assert.match(f.status.value,/身份与客服会话不匹配/)
 assert.equal(f.session.value.id,1)
})

test('token change for same profile invalidates current verification and discards late old gate',async()=>{
 const old=deferred()
 const f=fixture({verifyReply:call=>call.accountAuth==='Bearer fixture-token-a'?old.promise:{ok:true,identityVerified:true,buyer:{id:'101'}}})
 const oldLoad=f.load()
 assert.equal(f.verificationCalls.length,1)
 f.switchToken('fixture-token-rotated')
 const fresh=f.load()
 await fresh
 old.resolve({ok:true,identityVerified:true,buyer:{id:'202'}})
 await oldLoad
 assert.equal(f.verificationCalls.length,2)
 assert.equal(f.calls.filter(c=>c.action==='messages').length,1)
 assert.equal(f.calls[0].accountAuth,'Bearer fixture-token-rotated')
 assert.doesNotMatch(f.status.value,/身份与客服会话不匹配/)
})


test('new authenticated chat must have a matching start receipt before session persistence or history',async()=>{
 for(const result of [
   {ok:true,session:{id:77,hash:'new-fixture'},verifiedBuyerId:'202'},
   {ok:true,session:{id:77,hash:'new-fixture'},fixtureMissingVerifiedBuyerId:true},
 ]){
  const f=fixture({firstSession:false,reply:call=>call.action==='start'?result:historyPage([])})
  await f.start()
  assert.equal(JSON.parse(f.calls[0].body).expectedBuyerId,'101')
  assert.deepEqual(f.calls.map(c=>c.action),['start'])
  assert.equal(f.session.value,null)
  assert.equal(f.localStorage.getItem('koshop_public_chat:user:101'),null)
  assert.deepEqual(f.verificationCalls,[])
 }
 const good=fixture({firstSession:false,reply:call=>call.action==='start'?{ok:true,session:{id:78,hash:'valid-fixture'},verifiedBuyerId:'101'}:call.action==='messages'?historyPage([]):{ok:true,buyer:{id:'101'}}})
 await good.start()
 assert.equal(good.session.value.id,78)
 assert.equal(JSON.parse(good.localStorage.getItem('koshop_public_chat:user:101')).id,78)
 assert.equal(good.verificationCalls.length,0,'Verified current start receipt avoids repeating identity I/O')
})


test('credential-free guest chat keeps its separate session and does not call account verification',async()=>{
 const f=fixture({initialBuyerId:null,guestSession:{id:91,hash:'guest-fixture'}})
 f.auth.isAuthenticated=false
 f.switchToken('')
 await f.start()
 assert.equal(f.session.value.id,91)
 assert.deepEqual(f.verificationCalls,[])
 assert.ok(f.calls.some(c=>c.action==='messages'&&c.chat==='91'&&c.sessionHeader==='guest-fixture'&&!c.accountAuth))
})


test('same-session buyer context callers share one bounded upstream request',async()=>{
 const metadata=deferred()
 let contextCalls=0
 const f=fixture({reply:call=>{
  if(call.action==='context'){contextCalls++;return contextCalls===1?metadata.promise:{ok:true,buyer:{id:'101'},product:{title:'duplicate'}}}
  return historyPage([])
 }})
 const first=f.loadContext(),second=f.loadContext()
 await waitForDispatch(f,'context')
 assert.equal(contextCalls,1,'Identical in-flight context must coalesce')
 metadata.resolve({ok:true,buyer:{id:'101'},product:{title:'first fixture'}})
 assert.deepEqual(await Promise.all([first,second]),[true,true])
 assert.equal(f.context.value.product.title,'first fixture')
 assert.equal(f.verificationCalls.length,1)
 await f.loadContext()
 assert.equal(contextCalls,2,'Later refresh after settlement remains possible')
})

test('obsolete context flight cannot release or overwrite the new account flight',async()=>{
 const old=deferred(),fresh=deferred()
 const f=fixture({reply:call=>call.chat==='1'?old.promise:fresh.promise})
 const first=f.loadContext()
 await waitForDispatch(f,'context')
 f.switchAccount(202)
 const second=f.loadContext()
 const third=f.loadContext()
 for(let i=0;i<25&&f.calls.filter(c=>c.chat==='2').length===0;i++)await Promise.resolve()
 assert.equal(f.calls.filter(c=>c.chat==='2').length,1)
 old.resolve({ok:false,fixtureHttpStatus:503,message:'old failure'})
 await first
 const fourth=f.loadContext()
 fresh.resolve({ok:true,buyer:{id:'202'},product:{title:'new fixture'}})
 assert.deepEqual(await Promise.all([second,third,fourth]),[true,true,true])
 assert.equal(f.calls.filter(c=>c.chat==='2').length,1)
 assert.equal(f.context.value.product.title,'new fixture')
})


test('repeated open owns only one body scroll lock and one start lifecycle', async () => {
  const context = deferred()
  const f = fixture({reply: call => call.action==='context'?context.promise:call.action==='messages'?historyPage([]):{ok:true}})
  f.document.body.style.overflow='auto'
  f.show()
  await waitForDispatch(f,'context')
  f.show()
  assert.equal(f.open.value,true)
  assert.equal(f.document.body.style.overflow,'hidden')
  f.close()
  assert.equal(f.document.body.style.overflow,'auto','duplicate open must restore the original body scroll policy')
  assert.equal(f.open.value,false)
  context.resolve({ok:true})
  await Promise.resolve()
  f.document.body.style.overflow='scroll'
  f.close()
  assert.equal(f.document.body.style.overflow,'scroll','repeated close must not replace another body policy')
  f.show()
  assert.equal(f.document.body.style.overflow,'hidden')
  f.close()
  assert.equal(f.document.body.style.overflow,'scroll','reopen must acquire the current body policy')
  f.show()
  f.document.body.style.overflow='clip'
  f.close()
  assert.equal(f.document.body.style.overflow,'clip','release must not overwrite an explicit later body policy')
})

test('closing an overlay that never acquired the body lock leaves the page policy untouched', () => {
  const f=fixture()
  f.document.body.style.overflow='clip'
  f.close()
  assert.equal(f.document.body.style.overflow,'clip')
})

test('status-only buyer text retry queries the exact previous ID and never dispatches a new message',async()=>{
 const old={key:'fixture-old-text',requestId:'synthetic-previous-request'}
 const pendingError=Object.assign(Error('上一条发送已超过自动重试期限，本次未发送。'),{code:'IDEMPOTENCY_STORAGE_UNAVAILABLE',pending:old})
 let committed=false
 const f=fixture({pendingError,reply:call=>call.action==='send-status'
  ? committed?{ok:true,status:'committed',message:{id:901,sender:'buyer',type:'text',content:'synthetic old'}}:{ok:true,status:'not_found'}
  :{ok:false,message:'unexpected physical send'}})
 f.draft.value='synthetic old'
 await f.send()
 assert.deepEqual(f.calls.map(x=>[x.action,x.requestId]),[['send-status',old.requestId]])
 assert.equal(f.draft.value,'synthetic old')
 assert.deepEqual(f.cleared,[])
 assert.match(f.status.value,/超过自动重试期限/)
 committed=true
 await f.send()
 assert.deepEqual(f.calls.map(x=>x.action),['send-status','send-status'])
 assert.deepEqual(f.cleared,[old])
 assert.equal(f.draft.value,'')
 assert.equal(f.messages.value[0].id,901)
})

test('status-only media and card retries query old IDs, never POST replacement uploads or cards',async()=>{
 const old={key:'fixture-old-card-media',requestId:'synthetic-previous-media-card'}
 const pendingError=Object.assign(Error('上一条发送已超过自动重试期限，本次未发送。'),{code:'IDEMPOTENCY_STORAGE_UNAVAILABLE',pending:old})
 const f=fixture({pendingError,reply:call=>call.action==='send-status'?{ok:true,status:'not_found'}:{ok:false,message:'unexpected physical send'}})
 const file=new File(['synthetic'],'fixture.png',{type:'image/png'})
 await f.upload({target:{files:[file],value:'fixture'}},'image')
 f.picker.value='products'
 await f.sendCard({id:'product-1',title:'synthetic',price:'1.00'})
 assert.deepEqual(f.calls.map(x=>[x.action,x.requestId]),[['send-status',old.requestId],['send-status',old.requestId]])
 assert.deepEqual(f.cleared,[])
 assert.match(f.status.value,/超过自动重试期限/)
})

test('buyer background status reconciliation rotates bounded batches with active requests first',async()=>{
 const now=Date.now()
 const pendingRows=Array.from({length:45},(_,i)=>({kind:'text',key:'key-'+i,requestId:'req-'+i,createdAt:i<30?now-31*24*60*60*1000:now-1000}))
 const f=fixture({pendingRows,reply:()=>({ok:true,status:'not_found'})})
 await f.reconcilePendingRequests()
 assert.equal(f.calls.length,20)
 assert.deepEqual(f.calls.slice(0,15).map(x=>x.requestId),pendingRows.slice(30).map(x=>x.requestId))
 await f.reconcilePendingRequests()
 assert.equal(f.calls.length,40)
 await f.reconcilePendingRequests()
 assert.equal(f.calls.length,60)
 assert.equal(new Set(f.calls.map(x=>x.requestId)).size,45)
 assert.deepEqual(f.cleared,[])
})

test('archived receipt is read-only evidence, never clears a buyer pending ID or fabricates a message',async()=>{
 const row={kind:'text',key:'fixture-archived',requestId:'synthetic-archived-request'}
 const f=fixture({pendingRows:[row],reply:call=>call.action==='send-status'?{ok:true,status:'archived',messageId:'7'}:{ok:false,message:'unexpected physical send'}})
 f.draft.value='synthetic draft'
 await f.reconcilePendingRequests()
 assert.deepEqual(f.calls.map(x=>[x.action,x.requestId]),[['send-status',row.requestId]])
 assert.equal(f.draft.value,'synthetic draft')
 assert.deepEqual(f.cleared,[])
 assert.deepEqual(f.messages.value,[])
 assert.match(f.status.value,/已归档.*未自动重发/)
})


test('opening chat starts normal polling while pending status hangs and duplicate sweep is single-flight',async()=>{
 const hold=deferred()
 const rows=[{kind:'text',key:'old',requestId:'old-id'}]
 const f=fixture({pendingRows:rows,reply:call=>call.action==='send-status'?hold.promise:call.action==='messages'?historyPage([]):{ok:true}})
 f.open.value=true;let started=false
 const start=f.start().then(()=>{started=true})
 await new Promise(setImmediate)
 assert.ok(f.calls.some(x=>x.action==='send-status'),'expected status sweep to start')
 const startedBeforeReceipt=started,normalPoll=f.intervals.size
 const duplicate=f.reconcilePendingRequests()
 await new Promise(setImmediate)
 const beforeRelease=f.calls.filter(x=>x.action==='send-status').length
 hold.resolve({ok:true,status:'not_found'})
 await Promise.all([start,duplicate])
 assert.equal(startedBeforeReceipt,true,'Normal startup must not wait for an uncertain receipt')
 assert.equal(normalPoll,1)
 assert.equal(beforeRelease,1,'Another sweep must not dispatch the same in-flight receipt')
})
test('status rotation advances from actual last key when earlier records disappear',async()=>{
 const rows=Array.from({length:45},(_,i)=>({kind:'text',key:'key-'+String(i).padStart(2,'0'),requestId:'req-'+String(i).padStart(2,'0')}))
 const f=fixture({pendingRows:rows,reply:()=>({ok:true,status:'not_found'})})
 await f.reconcilePendingRequests()
 rows.splice(0,20)
 await f.reconcilePendingRequests()
 assert.deepEqual(f.calls.slice(20,40).map(x=>x.requestId),rows.slice(0,20).map(x=>x.requestId))
})
test('status sweep bounds total dispatch time and the final request deadline',async()=>{
 const rows=Array.from({length:20},(_,i)=>({kind:'text',key:'key-'+i,requestId:'req-'+String(i).padStart(2,'0')}))
 const f=fixture({pendingRows:rows,reply:()=>{f.advanceSweepClock(5000);return {ok:true,status:'not_found'}}})
 await f.reconcilePendingRequests()
 assert.deepEqual(f.calls.map(x=>x.deadlineMs),[5000,5000,2000])
})
test('visible polling resumes bounded reconciliation no more than every fifteen seconds',async()=>{
 const f=fixture({pendingRows:[{kind:'text',key:'old',requestId:'old-id'}],reply:call=>call.action==='send-status'?{ok:true,status:'not_found'}:call.action==='messages'?historyPage([]):{ok:true}})
 f.open.value=true;await f.start();await new Promise(setImmediate)
 const count=()=>f.calls.filter(x=>x.action==='send-status').length
 assert.equal(count(),1)
 f.advanceSweepClock(2500);f.tickPoll();await new Promise(setImmediate)
 assert.equal(count(),1)
 f.advanceSweepClock(12500);f.tickPoll();await new Promise(setImmediate)
 assert.equal(count(),2)
 f.document.hidden=true;f.advanceSweepClock(15000);f.tickPoll();await new Promise(setImmediate)
 assert.equal(count(),2)
})
test('unavailable authoritative pending state never falls back to a stale legacy shadow',async()=>{
 const f=fixture({pendingRows:[{kind:'text',key:'old',requestId:'cleared-shadow-id'}],pendingListError:Error('temporary indexedDB outage'),reply:()=>({ok:true,status:'not_found'})})
 await f.reconcilePendingRequests()
 assert.deepEqual(f.calls,[])
})

const buyerTextMessage=(content,id=700)=>({id,sender:'buyer',type:'text',content})
const editBuyerDraft=(view,value)=>view.onDraftInput({target:{value}})
test('direct text acknowledgement cannot erase A-to-B-to-A newly edited draft',async()=>{
 const receipt=deferred()
 const f=fixture({reply:call=>call.action==='send'?receipt.promise:{ok:true,status:'not_found'}})
 editBuyerDraft(f,'same text')
 const sending=f.send();await waitForDispatch(f,'send')
 editBuyerDraft(f,'different text');editBuyerDraft(f,'same text')
 receipt.resolve({ok:true,message:buyerTextMessage('same text')})
 await sending
 assert.equal(f.draft.value,'same text','New revision belongs to buyer, not the old send')
 assert.equal(f.cleared.length,1)
 assert.equal(f.messages.value[0].content,'same text')
})
test('background exact committed text settles original unchanged uncertain draft before retry can send',async()=>{
 const pendingRows=[];let committed=false
 const f=fixture({pendingRows,reply:call=>{
   if(call.action==='send')return {fixtureHttpStatus:504,ok:false,message:'uncertain fixture'}
   return committed?{ok:true,status:'committed',message:buyerTextMessage('uncertain text')}:{ok:true,status:'not_found'}
 }})
 editBuyerDraft(f,'uncertain text')
 await f.send()
 assert.equal(f.draft.value,'uncertain text')
 pendingRows.push({kind:'text',key:'fixture-1-text',requestId:'fixture-request-1'})
 committed=true;await f.reconcilePendingRequests()
 assert.equal(f.draft.value,'')
 assert.equal(f.cleared.length,1)
 await f.send()
 assert.equal(f.calls.filter(call=>call.action==='send').length,1,'Confirmed same draft is not sent twice')
})
test('background receipt preserves a new same-content edit and rejects a mismatched text result',async()=>{
 const pendingRows=[];let result='not_found'
 const f=fixture({pendingRows,reply:call=>{
   if(call.action==='send')return {fixtureHttpStatus:504,ok:false,message:'uncertain fixture'}
   if(result==='not_found')return {ok:true,status:'not_found'}
   return {ok:true,status:'committed',message:buyerTextMessage(result)}
 }})
 editBuyerDraft(f,'uncertain text')
 await f.send();pendingRows.push({kind:'text',key:'fixture-1-text',requestId:'fixture-request-1'})
 result='wrong text'
 await f.reconcilePendingRequests()
 assert.equal(f.cleared.length,0,'Receipt for incorrect text cannot consume the exact pending token')
 assert.equal(f.messages.value.length,0)
 editBuyerDraft(f,'other text');editBuyerDraft(f,'uncertain text')
 result='uncertain text';await f.reconcilePendingRequests()
 assert.equal(f.draft.value,'uncertain text','Newly edited identical text remains a new draft')
 assert.equal(f.cleared.length,1)
})
test('retry waiting for pending storage cannot physically resend a background-confirmed revision',async()=>{
 const pendingRows=[],gate=deferred(),entered=deferred();let committed=false
 const f=fixture({pendingRows,pendingAllocateGate:async({allocated})=>{if(allocated){entered.resolve();await gate.promise}},reply:call=>{
   if(call.action==='send')return {fixtureHttpStatus:504,ok:false,message:'uncertain fixture'}
   return committed?{ok:true,status:'committed',message:buyerTextMessage('uncertain text')}:{ok:true,status:'not_found'}
 }})
 editBuyerDraft(f,'uncertain text')
 await f.send();pendingRows.push({kind:'text',key:'fixture-1-text',requestId:'fixture-request-1'})
 const retry=f.send();await entered.promise
 committed=true;await f.reconcilePendingRequests();gate.resolve();await retry
 assert.equal(f.calls.filter(call=>call.action==='send').length,1)
 assert.equal(f.allocated.length,1,'Exact revision guard stops storage allocation after confirmed receipt')
 assert.equal(f.draft.value,'')
})
test('closing and reopening same exact buyer chat preserves receipt ownership without erasing other account',async()=>{
 const pendingRows=[];let committed=false
 const f=fixture({pendingRows,reply:call=>{
   if(call.action==='send')return {fixtureHttpStatus:504,ok:false,message:'uncertain fixture'}
   return committed?{ok:true,status:'committed',message:buyerTextMessage('uncertain text')}:{ok:true,status:'not_found'}
 }})
 editBuyerDraft(f,'uncertain text')
 await f.send();pendingRows.push({kind:'text',key:'fixture-1-text',requestId:'fixture-request-1'})
 f.close();committed=true;await f.reconcilePendingRequests()
 assert.equal(f.draft.value,'','Same live account/session can settle its old unchanged draft')
 f.switchAccount();editBuyerDraft(f,'uncertain text')
 await f.reconcilePendingRequests()
 assert.equal(f.draft.value,'uncertain text','Previous-account receipt cannot clear new draft')
})

test('other tab clearing an uncertain token cannot cause a replacement allocation for the same draft',async()=>{
 let absent=false,committed=false
 const f=fixture({pendingAllocateResult:({createId})=>{if(absent)createId()},reply:call=>{
   if(call.action==='send')return {fixtureHttpStatus:504,ok:false,message:'uncertain fixture'}
   return committed?{ok:true,status:'committed',message:buyerTextMessage('uncertain text')}:{ok:true,status:'not_found'}
 }})
 editBuyerDraft(f,'uncertain text')
 await f.send();absent=true
 await f.send()
 assert.equal(f.allocated.length,1,'Missing old local row does not authorize a new request ID')
 assert.equal(f.calls.filter(call=>call.action==='send').length,1)
 assert.equal(f.draft.value,'uncertain text')
 assert.equal(f.calls.filter(call=>call.action==='send-status').at(-1).requestId,'fixture-request-1')
 committed=true;await f.send()
 assert.equal(f.calls.filter(call=>call.action==='send').length,1)
 assert.equal(f.draft.value,'')
})
test('different durable receipt for same payload never replaces an in-memory exact uncertain revision',async()=>{
 let replaced=false
 const f=fixture({pendingAllocateResult:()=>replaced?{key:'fixture-1-text',requestId:'new-other-tab-token'}:undefined,reply:call=>{
   if(call.action==='send')return {fixtureHttpStatus:504,ok:false,message:'uncertain fixture'}
   return {ok:true,status:'not_found'}
 }})
 editBuyerDraft(f,'uncertain text')
 await f.send();replaced=true;await f.send()
 assert.equal(f.calls.filter(call=>call.action==='send').length,1)
 assert.equal(f.calls.filter(call=>call.action==='send-status').at(-1).requestId,'fixture-request-1')
 assert.equal(f.cleared.length,0)
 assert.equal(f.draft.value,'uncertain text')
})


test('buyer direct receipt waits for native composition cancellation without releasing the original ID',async()=>{
 const receipt=deferred()
 const f=fixture({reply:call=>call.action==='send'?receipt.promise:{ok:true,status:'committed',message:buyerTextMessage('previous text')}})
 editBuyerDraft(f,'previous text')
 const sending=f.send();await waitForDispatch(f,'send')
 f.onCompositionStart();f.onDraftInput({target:{value:'previous text 中'},isComposing:true})
 receipt.resolve({ok:true,message:buyerTextMessage('previous text')});await sending
 assert.deepEqual(f.cleared,[],'Native composition must retain exact committed send proof until input settles')
 assert.equal(f.draft.value,'previous text 中')
 f.onCompositionEnd({target:{value:'previous text'}})
 await new Promise(setImmediate)
 assert.equal(f.draft.value,'','Canceled composition is not a new revision')
 assert.equal(f.cleared.length,1)
 await f.send()
 assert.equal(f.calls.filter(x=>x.action==='send').length,1,'No second physical send after canceling candidate input')
})
test('buyer committed receipt preserves newly finalized IME text and scopes cleanup to original identity',async()=>{
 const receipt=deferred()
 const f=fixture({reply:call=>call.action==='send'?receipt.promise:{ok:true,status:'committed',message:buyerTextMessage('old text')}})
 editBuyerDraft(f,'old text')
 const sending=f.send();await waitForDispatch(f,'send')
 f.onCompositionStart();f.onDraftInput({target:{value:'old text 新'},isComposing:true})
 receipt.resolve({ok:true,message:buyerTextMessage('old text')});await sending
 assert.deepEqual(f.cleared,[])
 f.onCompositionEnd({target:{value:'old text 新输入'}});await new Promise(setImmediate)
 assert.equal(f.draft.value,'old text 新输入')
 assert.equal(f.cleared.length,1)
 f.onCompositionStart();f.switchAccount();f.onCompositionEnd({target:{value:'old private composing text'}})
 assert.equal(f.draft.value,'','Stale native composition end cannot write into new identity')
})
test('buyer close during unfinished native composition restores committed input and does not strand the send guard',()=>{
 const f=fixture()
 editBuyerDraft(f,'committed input')
 f.onCompositionStart();f.onDraftInput({target:{value:'committed input 未完成'},isComposing:true})
 f.close()
 assert.equal(f.isComposing.value,false)
 assert.equal(f.draft.value,'committed input')
 f.onCompositionEnd({target:{value:'late unmounted input'}})
 assert.equal(f.draft.value,'committed input')
})

test('buyer chat startup carries the exact product slug for public product-card verification', async () => {
  const productDetail = readFileSync(new URL('../src/views/ProductDetail.vue', import.meta.url), 'utf8')
  assert.match(productDetail, /slug:value\.slug/, 'Product detail must persist the authoritative product slug with its ID')
  const f = fixture({ firstSession: false })
  f.localStorage.setItem('koshop_last_product', JSON.stringify({ id: 42, slug: 'verified-product', title: 'untrusted display title' }))
  await f.start()
  const start = f.calls.find(call => call.action === 'start')
  assert.ok(start, 'Expected buyer chat start request')
  assert.equal(JSON.parse(start.body).product.slug, 'verified-product')
  assert.equal(JSON.parse(start.body).product.id, 42)
})


test('buyer chat presents only configured brand and supported actions', () => {
  const empty = fixture({siteConfig:null})
  assert.equal(empty.chatTitle.value,'店铺客服')
  const branded = fixture({siteConfig:{brand:{site_name:'  验收测试商城  '}}})
  assert.equal(branded.chatTitle.value,'验收测试商城')
  assert.equal(fixture({siteConfig:{brand:{site_name:'  '}}}).chatTitle.value,'店铺客服')
  const toolNames = empty.tools.value.map(tool=>tool.name)
  assert.ok(toolNames.includes('拍照'))
  assert.ok(toolNames.includes('照片'))
  assert.ok(toolNames.includes('视频'))
  for (const unavailable of ['语音','打款','文件']) assert.ok(!toolNames.includes(unavailable))
  const source = readFileSync(new URL('../src/components/CustomerChatOverlay.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(source,/真实体验分|★★★★★|店铺客服在线|该功能即将上线/)
  assert.match(source,/客服会话已连接，您可以留言/)
  assert.match(source,/aria-label="关闭客服"/)
  assert.match(source,/aria-label="更多发送选项"/)
})
