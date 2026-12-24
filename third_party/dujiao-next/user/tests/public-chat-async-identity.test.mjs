import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function storage() {
  const rows = new Map()
  return {
    getItem: key => rows.get(key) ?? null,
    setItem: (key, value) => rows.set(key, value),
    removeItem: key => rows.delete(key)
  }
}

// Execute the actual component script with isolated Vue refs, synthetic auth,
// simulated deferred media prep and a fake fetch. No external account or API.
function fixture({ firstSession = true, secondSession = true, compress = async f => f, reply, pendingRows = [] } = {}) {
  const source = readFileSync(new URL('../src/components/CustomerChatOverlay.vue', import.meta.url), 'utf8')
  const script = source.split('<script setup lang="ts">')[1].split('</script>')[0]
    .replace(/^import .*$/gm, '')
    .replace('import.meta.env.VITE_PUBLIC_CHAT_API_URL', "'https://example.invalid/chat'")
  const auth = { isAuthenticated: true, user: { id: 101 }, token: 'fixture-token-a' }
  const localStorage = storage()
  const sessionStorage = storage()
  const publicChatSessionKey = id => id ? 'koshop_public_chat:user:' + id : 'koshop_public_chat:guest'
  if (firstSession) localStorage.setItem(publicChatSessionKey(101), JSON.stringify({ id: 1, hash: 'fixture-a' }))
  if (secondSession) localStorage.setItem(publicChatSessionKey(202), JSON.stringify({ id: 2, hash: 'fixture-b' }))
  localStorage.setItem('koshop_browser_id', 'fixture-browser')
  const calls = []
  const allocated = []
  const cleared = []
  let onIdentityChange
  const deps = {
    ref: value => ({ value }),
    computed: getter => ({ get value() { return getter() } }),
    watch: (_source, callback) => { onIdentityChange = callback },
    nextTick: async () => {},
    onMounted: () => {},
    onBeforeUnmount: () => {},
    useRouter: () => ({}),
    useUserAuthStore: () => auth,
    compressImage: compress,
    getVideoThumbnail: async () => null,
    publicChatSessionKey,
    getPendingPublicChatRequest: (_s, chatId, kind, payload) => {
      allocated.push({ chatId, kind, payload })
      return { key: 'fixture-' + chatId + '-' + kind, requestId: 'fixture-request-' + allocated.length }
    },
    listPendingPublicChatRequests: (_s, chatId) => chatId === 1 ? pendingRows : [],
    clearPendingPublicChatRequest: (_s, record) => cleared.push(record),
    mergePublicChatMessages: (a, b) => [...a, ...b],
    latestPublicChatMessageId: messages => Math.max(0, ...messages.map(m => Number(m.id))),
    localStorage,
    sessionStorage,
    window: { localStorage, location: { search: '' }, setInterval: () => 1, removeEventListener: () => {} },
    location: { search: '' },
    document: { hidden: false, body: { style: {} } },
    fetch: async (url, options) => {
      const call = { action: url.pathname.split('/').at(-1), chat: url.searchParams.get('id'), requestId: url.searchParams.get('requestId'), body: options.body }
      calls.push(call)
      const data = reply ? await reply(call) : { ok: true, message: { id: 900, sender: 'buyer', type: call.action === 'upload' ? 'image' : 'text', content: 'synthetic' } }
      const status = data?.fixtureHttpStatus ?? 200
      return { ok: status >= 200 && status < 300, status, json: async () => {
        if (data?.fixtureMalformedJson) throw new SyntaxError('synthetic invalid JSON')
        return data
      } }
    },
  }
  const component = new Function(...Object.keys(deps), stripTypeScriptTypes(script) +
    '\nreturn { session, draft, isComposing, sendingUpload, sending, messages, status, upload, send, sendCard, picker, reconcilePendingRequests, more, emoji, close, start, uncertainTextSessionNotice, confirmUncertainTextRetry }')(...Object.values(deps))
  function switchAccount() {
    auth.user = { id: 202 }
    auth.token = 'fixture-token-b'
    onIdentityChange()
  }
  return { ...component, switchAccount, calls, allocated, cleared }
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
  const f = fixture({ reply: () => ({ ok: true, message: { id: 902, sender: 'buyer', type: 'product_card', content: '[商品] synthetic' } }) })
  f.picker.value = 'products'
  await f.sendCard({ id: 7, title: 'synthetic', price: 1 })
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
