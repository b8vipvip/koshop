import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { getConversationDraft, setConversationDraft } from '../src/utils/conversation-drafts.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'

function fixture(action = 'text', draft = '旧回复', cleared = true) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function reconcilePendingSends(')
  const end = source.indexOf('function open()', start)
  assert.ok(start >= 0 && end > start)
  const implementation = stripTypeScriptTypes(source.slice(start, end))
  const route = { value: { chatId: 'chat-a' } }
  const readOnly = { value: false }
  const draftsByConversation = { value: new Map([['chat-a', draft], ['chat-b', 'B 的草稿']]) }
  const picker = { value: 'products' }
  const choices = { value: [{ id: 'new-card' }] }
  const error={value:''}
  const appended = []
  const removals = []
  let respond
  const fetch = () => new Promise(resolve => { respond = resolve })
  const listPendingIdempotencyKeys = () => [{ action, requestId: 'old-request' }]
  const clearIdempotencyKeyByRequestId = (id, kind, requestId) => {
    removals.push([id, kind, requestId])
    return cleared
  }
  const saveDraft = (id, value) => {
    draftsByConversation.value = setConversationDraft(draftsByConversation.value, id, value)
  }
  const appendMessages = messages => appended.push(...messages)
  const sellerPage={current:true}
  const names = ['isSellerPageCurrent','route', 'readOnly', 'draftsByConversation', 'picker', 'choices', 'fetch',
    'listPendingIdempotencyKeys', 'clearIdempotencyKeyByRequestId', 'getConversationDraft', 'saveDraft', 'appendMessages', 'isCommittedSellerMessage','error']
  const controls = new Function(...names, 'let readViewGeneration=0;'+implementation + '; return {reconcile:reconcilePendingSends,advanceView(){readViewGeneration++}}')(
    ()=>sellerPage.current, route, readOnly, draftsByConversation, picker, choices, fetch, listPendingIdempotencyKeys,
    clearIdempotencyKeyByRequestId, getConversationDraft, saveDraft, appendMessages, isCommittedSellerMessage,error,
  )
  const finish = (message = { id: 1, sender: 'seller', type: 'text', content: '旧回复' }) => {
    respond({ ok: true, json: async () => ({ ok: true, status: 'committed', message }) })
  }
  return { ...controls, sellerPage, route, readOnly, picker, choices, appended, removals, finish, saveDraft,error,finishArchived:()=>respond({ok:true,json:async()=>({ok:true,status:'archived',messageId:'7'})}),
    draft: id => getConversationDraft(draftsByConversation.value, id) }
}

test('a delayed committed text response preserves a newer draft while removing the old request', async () => {
  const view = fixture()
  const pending = view.reconcile('chat-a')
  view.saveDraft('chat-a', '新回复尚未发送')
  view.finish()
  await pending
  assert.equal(view.draft('chat-a'), '新回复尚未发送')
  assert.equal(view.draft('chat-b'), 'B 的草稿')
  assert.deepEqual(view.removals, [['chat-a', 'text', 'old-request']])
  assert.equal(view.appended.length, 1)
})

test('the exact committed text still clears its retained draft', async () => {
  const view = fixture('text', '  旧回复  ')
  const pending = view.reconcile('chat-a')
  view.finish()
  await pending
  assert.equal(view.draft('chat-a'), '')
  assert.equal(view.draft('chat-b'), 'B 的草稿')
})

test('an already removed request cannot clear a later draft of the same text', async () => {
  const view = fixture('text', '旧回复', false)
  const pending = view.reconcile('chat-a')
  view.finish()
  await pending
  assert.equal(view.draft('chat-a'), '旧回复')
})

test('a committed card response after switching chats does not touch the new chat or picker', async () => {
  const view = fixture('card')
  const pending = view.reconcile('chat-a')
  view.route.value = { chatId: 'chat-b' }
  view.finish({ id: 2, sender: 'seller', type: 'product_card', content: '[商品] 旧商品', card:{koshopType:'product_card',productId:'old-product'} })
  await pending
  assert.equal(view.picker.value, 'products')
  assert.deepEqual(view.choices.value, [{ id: 'new-card' }])
  assert.equal(view.draft('chat-b'), 'B 的草稿')
  assert.equal(view.appended.length, 0)
  assert.deepEqual(view.removals, [['chat-a', 'card', 'old-request']])
})

test('background card confirmation does not close a newly opened picker in the same chat', async () => {
  const view = fixture('card')
  const pending = view.reconcile('chat-a')
  view.picker.value = 'orders'
  view.choices.value = [{ id: 'new-order' }]
  view.finish({ id: 2, sender: 'seller', type: 'product_card', content: '[商品] 旧商品', card:{koshopType:'product_card',productId:'old-product'} })
  await pending
  assert.equal(view.picker.value, 'orders')
  assert.deepEqual(view.choices.value, [{ id: 'new-order' }])
  assert.equal(view.appended.length, 1)
})

test('a transition to read-only history does not append an in-flight status result', async () => {
  const view = fixture()
  const pending = view.reconcile('chat-a')
  view.readOnly.value = true
  view.finish()
  await pending
  assert.equal(view.appended.length, 0)
  assert.equal(view.removals.length, 1)
})

test('committed flag with invalid message does not clear the pending send or draft', async () => {
  for(const message of [{id:1,type:'text',content:'旧回复'},{id:true,sender:'seller',type:'text',content:'旧回复'},{id:1,sender:'buyer',type:'text',content:'旧回复'}]){
    const view=fixture(),p=view.reconcile('chat-a');view.finish(message);await p
    assert.deepEqual(view.removals,[]);assert.deepEqual(view.appended,[]);assert.equal(view.draft('chat-a'),'旧回复')
  }
})

test('committed status for a different action or incomplete attachment never clears a pending ID',async()=>{
 const text={id:1,sender:'seller',type:'text',content:'旧回复'}
 const card={id:2,sender:'seller',type:'product_card',content:'商品',card:{koshopType:'product_card',productId:'42'}}
 const media={id:3,sender:'seller',type:'image',content:'图片',url:'/fixture.png',fileName:'fixture.png',size:123}
 for(const [action,message] of [['text',card],['card',text],['media',card],['card',{...card,card:null}],['media',{...media,url:''}]]){
  const view=fixture(action),pending=view.reconcile('chat-a');view.finish(message);await pending
  assert.equal(view.removals.length,0);assert.equal(view.appended.length,0)
 }
 const view=fixture('media'),pending=view.reconcile('chat-a');view.finish(media);await pending
 assert.equal(view.removals.length,1);assert.equal(view.appended.length,1)
})


test('earlier A status acknowledgement removes exact old proof but never clears new same-text draft or appends to reopened A',async()=>{
 const view=fixture()
 const pending=view.reconcile('chat-a')
 view.route.value={chatId:'chat-b'};view.advanceView()
 view.route.value={chatId:'chat-a'};view.advanceView();view.saveDraft('chat-a','旧回复')
 view.finish()
 await pending
 assert.deepEqual(view.removals,[['chat-a','text','old-request']])
 assert.equal(view.draft('chat-a'),'旧回复')
 assert.deepEqual(view.appended,[])
})


test('archived receipt status retains the original pending ID and draft without fabricating a message',async()=>{
  const view=fixture(),pending=view.reconcile('chat-a')
  view.finishArchived();await pending
  assert.deepEqual(view.removals,[])
  assert.deepEqual(view.appended,[])
  assert.equal(view.draft('chat-a'),'旧回复')
  assert.match(view.error.value,/已归档.*未自动重发/)
})


test('late status from the old seller cannot apply to the replacement seller view',async()=>{
 const view=fixture(),pending=view.reconcile('chat-a')
 view.sellerPage.current=false
 view.finish();await pending
 assert.deepEqual(view.appended,[])
 assert.equal(view.draft('chat-a'),'旧回复')
})
