import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { clearIdempotencyKey, getOrCreateIdempotencyKey, isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fixture(fetchImpl, timedOut = false) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function sendCard(')
  const end = source.indexOf('\n\nconst nearBottom', start)
  assert.ok(start >= 0 && end > start, 'sendCard implementation must be present')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = { value: { chatId: 'chat-44' } }
  const sendingCard = { value: false }
  const picker = { value: 'products' }
  const choices = { value: [{ id: 'product-1' }] }
  const error = { value: '' }
  const appended = []
  const beginOperation = () => ({ controller: new AbortController(), timedOut: () => timedOut, finish() {} })
  const appendMessages = messages => appended.push(...messages)
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) }
  const durableKey = (chatId, action, payload) => getOrCreateIdempotencyKey(chatId, action, payload, storage)
  const clearKey = (chatId, action, payload, requestId) => clearIdempotencyKey(chatId, action, payload, requestId, storage)
  const sendCard = new Function('route', 'sendingCard', 'picker', 'choices', 'error',
    'beginOperation', 'appendMessages', 'fetch', 'reconcilePendingSends', 'isUncertainMessageRequest', 'uncertainMessageRequestText', 'getOrCreateIdempotencyKey', 'clearIdempotencyKey', 'isCommittedSellerMessage',
    outputText + '; return sendCard')(
    route, sendingCard, picker, choices, error, beginOperation, appendMessages, fetchImpl, () => {},
    isUncertainMessageRequest, uncertainMessageRequestText, durableKey, clearKey, isCommittedSellerMessage,
  )
  return { sendCard, sendingCard, picker, error, appended }
}

test('card sends are single-flight while a request is pending', async () => {
  const pending = deferred()
  let calls = 0
  const view = fixture(() => { calls++; return pending.promise })
  const item = { id: 'product-1', title: '商品 A', price: '10.00', cover: '/a.png' }

  const first = view.sendCard(item)
  const second = view.sendCard(item)
  assert.equal(calls, 1)
  assert.equal(view.sendingCard.value, true)

  pending.resolve({ ok: true, json: async () => ({ ok: true, message: { id: 901, sender: 'seller', type: 'product_card', content: '[商品] 商品 A', card:{koshopType:'product_card',productId:'product-1'} } }) })
  await Promise.all([first, second])

  assert.equal(view.sendingCard.value, false)
  assert.equal(view.picker.value, '')
  assert.deepEqual(view.appended, [{ id: 901, sender: 'seller', type: 'product_card', content: '[商品] 商品 A', card:{koshopType:'product_card',productId:'product-1'} }])
})

test('a failed card send releases the lock and preserves the selected card picker', async () => {
  const view = fixture(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, message: '上游发送失败' }),
  }))

  await view.sendCard({ id: 'product-1', title: '商品 A', price: '10.00' })

  assert.equal(view.sendingCard.value, false)
  assert.equal(view.picker.value, 'products')
  assert.equal(view.error.value, '上游发送失败')
})

test('a timed-out card request is reported as uncertain instead of a safe-to-retry failure', async () => {
  const view = fixture(async () => { throw new DOMException('request aborted', 'AbortError') }, true)

  await view.sendCard({ id: 'product-1', title: '商品 A', price: '10.00' })

  assert.equal(view.sendingCard.value, false)
  assert.equal(view.picker.value, 'products')
  assert.match(view.error.value, /结果尚未确认/)
  assert.match(view.error.value, /检查当前会话消息记录/)
})

test('retrying the same uncertain card send reuses its idempotency key', async () => {
  const requestIds = []
  let calls = 0
  const view = fixture(async (_url, options) => {
    requestIds.push(JSON.parse(options.body).requestId)
    calls++
    if (calls === 1) throw new DOMException('aborted', 'AbortError')
    return { ok: true, status: 200, json: async () => ({ ok: true, message: { id: 903, sender: 'seller', type: 'product_card', content: '[商品] 商品 A', card:{koshopType:'product_card',productId:'product-1'} } }) }
  }, true)
  const item = { id: 'product-1', title: '商品 A', price: '10.00', cover: '/a.png' }

  await view.sendCard(item)
  await view.sendCard(item)
  assert.equal(requestIds.length, 2)
  assert.equal(requestIds[0], requestIds[1])
})

test('malformed card acknowledgement preserves picker and reuses pending ID', async () => {
  const ids=[]
  const view=fixture(async (_url,options)=>{
    ids.push(JSON.parse(options.body).requestId)
    return {ok:true,status:200,json:async()=>({ok:true,message:ids.length===1?'invalid':{id:30,sender:'seller',type:'product_card',content:'[商品]',card:{koshopType:'product_card',productId:'product-1'}}})}
  })
  const item={id:'product-1',title:'商品 A',price:'10.00'}
  await view.sendCard(item);assert.equal(view.picker.value,'products');assert.match(view.error.value,/结果尚未确认/)
  await view.sendCard(item);assert.equal(view.picker.value,'');assert.equal(ids[0],ids[1])
})

test('a different card identity or action cannot acknowledge the selected card',async()=>{
 const ids=[],valid={id:30,sender:'seller',type:'product_card',content:'[商品] A',card:{koshopType:'product_card',productId:'product-1'}}
 const acks=[{...valid,card:{koshopType:'product_card',productId:'product-2'}},{...valid,type:'order_card',card:{koshopType:'order_card',orderId:'product-1'}},{...valid,card:null},valid]
 const view=fixture(async(_url,options)=>{ids.push(JSON.parse(options.body).requestId);return{ok:true,status:200,json:async()=>({ok:true,message:acks.shift()})}})
 const item={id:'product-1',title:'商品 A',price:'10.00'}
 for(let i=0;i<4;i++){
  await view.sendCard(item)
  if(i<3){assert.equal(view.picker.value,'products');assert.match(view.error.value,/结果尚未确认/)}
 }
 assert.equal(view.picker.value,'');assert.equal(view.appended.length,1);assert.equal(new Set(ids).size,1)
})
