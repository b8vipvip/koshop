import { recordSellerCleanupResult } from '../src/utils/message-request-outcome.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { getConversationDraft, setConversationDraft } from '../src/utils/conversation-drafts.mjs'
import { createSellerPendingStatusSweep } from '../src/utils/seller-pending-status-sweep.mjs'
import { isCommittedSellerMessage } from '../src/utils/seller-send-ack.mjs'

function fixture(action = 'text', draft = '旧回复', cleared = true, options={}) {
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
  const error={value:''},pendingSendNotice={value:''},pendingCleanup={value:{ids:new Set(),overflow:false}}
  let clock=0
  const pendingStatusSweep=createSellerPendingStatusSweep(()=>clock)
  const calls=[]
  const appended = []
  const removals = []
  let respond
  const fetch = (url,init) => {
    const requestId=new URL(url,'https://fixture.invalid').searchParams.get('requestId')
    calls.push(requestId)
    assert.equal(init.headers['x-koshop-seller-pending-scope'],'a'.repeat(64))
    return options.reply?options.reply(requestId,init):new Promise(resolve => { respond = resolve })
  }
  const listPendingIdempotencyKeys = () => {if(options.storageFailure)throw Error('synthetic storage unavailable');return options.rows??[{ action, requestId: 'old-request' }]}
  let clearResult=cleared
  const clearIdempotencyKeyByRequestId = (id, kind, requestId) => {
    removals.push([id, kind, requestId])
    return clearResult
  }
  const saveDraft = (id, value) => {
    draftsByConversation.value = setConversationDraft(draftsByConversation.value, id, value)
  }
  const appendMessages = messages => appended.push(...messages)
  const sellerPage={current:true}
  const owner={scope:'a'.repeat(64),requests:{listPendingIdempotencyKeys,clearIdempotencyKeyByRequestId}}
  const pendingIdentity={current:()=>owner,rejectResponse:()=>false}
  const names = ['pendingIdentity','isSellerPageCurrent','route', 'readOnly', 'draftsByConversation', 'picker', 'choices', 'fetch',
    'listPendingIdempotencyKeys', 'clearIdempotencyKeyByRequestId', 'getConversationDraft', 'saveDraft', 'appendMessages', 'isCommittedSellerMessage','error','pendingStatusSweep','pendingSendNotice','pendingCleanup','recordSellerCleanupResult']
  const controls = new Function(...names, 'let readViewGeneration=0;'+implementation + '; return {reconcile:reconcilePendingSends,advanceView(){readViewGeneration++}}')(
    pendingIdentity,()=>sellerPage.current, route, readOnly, draftsByConversation, picker, choices, fetch, listPendingIdempotencyKeys,
    clearIdempotencyKeyByRequestId, getConversationDraft, saveDraft, appendMessages, isCommittedSellerMessage,error,pendingStatusSweep,pendingSendNotice,pendingCleanup,recordSellerCleanupResult,
  )
  const finish = (message = { id: 1, sender: 'seller', type: 'text', content: '旧回复' }) => {
    respond({ ok: true, json: async () => ({ ok: true, status: 'committed', message }) })
  }
  return { ...controls, calls,pendingCleanup, pendingSendNotice,setClearResult:value=>{clearResult=value}, advanceClock:n=>{clock+=n}, sellerPage, route, readOnly, picker, choices, appended, removals, finish, saveDraft,error,finishArchived:()=>respond({ok:true,json:async()=>({ok:true,status:'archived',messageId:'7'})}),finishProcessing:()=>respond({ok:true,json:async()=>({ok:true,status:'processing'})}),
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
  assert.match(view.pendingSendNotice.value,/已归档.*未自动重发/)
  view.error.value='';assert.match(view.pendingSendNotice.value,/已归档/)
})


test('late status from the old seller cannot apply to the replacement seller view',async()=>{
 const view=fixture(),pending=view.reconcile('chat-a')
 view.sellerPage.current=false
 view.finish();await pending
 assert.deepEqual(view.appended,[])
 assert.equal(view.draft('chat-a'),'旧回复')
})


test('actual seller reconciliation rotates 45 retained archived IDs, throttles periodic scans and reaches a late committed ID',async()=>{
 const rows=Array.from({length:45},(_,i)=>({action:'text',requestId:'request-'+String(i).padStart(2,'0')}))
 const view=fixture('text','unrelated draft',true,{rows,reply:async id=>({ok:true,json:async()=>id===rows[44].requestId?{ok:true,status:'committed',message:{id:77,type:'text',sender:'seller',content:'old'}}:{ok:true,status:'archived'}})})
 await view.reconcile('chat-a',1,true)
 assert.equal(view.calls.length,20)
 await view.reconcile('chat-a',1,true);assert.equal(view.calls.length,20)
 view.advanceClock(15000);await view.reconcile('chat-a',1,true);assert.equal(view.calls.length,40)
 view.advanceClock(15000);await view.reconcile('chat-a',1,true)
 assert.equal(new Set(view.calls).size,45)
 assert.equal(view.calls.length,45)
 assert.deepEqual(view.removals,[['chat-a','text',rows[44].requestId]])
 assert.equal(view.appended.length,1)
 assert.match(view.pendingSendNotice.value,/已归档/)
 assert.equal(view.draft('chat-a'),'unrelated draft')
})

test('overlapping same view reconciliation is single-flight while a newer view has a distinct lease',async()=>{
 const view=fixture()
 const first=view.reconcile('chat-a')
 await view.reconcile('chat-a',3)
 assert.equal(view.calls.length,1)
 view.finishProcessing();await first
 await Promise.resolve()
 assert.equal(view.calls.length,1)
 view.advanceClock(15000)
 const second=view.reconcile('chat-a',1,true)
 assert.equal(view.calls.length,2)
 view.finishArchived();await second
})


test('storage enumeration failure releases sweep lease and does not dispatch or clear anything',async()=>{
 const view=fixture('text','original draft',true,{storageFailure:true})
 await view.reconcile('chat-a')
 assert.deepEqual(view.calls,[])
 assert.deepEqual(view.removals,[])
 assert.match(view.pendingSendNotice.value,/无法读取.*未自动重发/)
 assert.equal(view.draft('chat-a'),'original draft')
})
test('deadline advances only performed rows and the next sweep resumes unexamined requests',async()=>{
 const rows=Array.from({length:45},(_,i)=>({action:'text',requestId:'request-'+String(i).padStart(2,'0')}))
 let view
 view=fixture('text','draft',true,{rows,reply:async()=>{view.advanceClock(6000);return {ok:true,json:async()=>({ok:true,status:'archived'})}}})
 await view.reconcile('chat-a')
 assert.deepEqual(view.calls,['request-00','request-01'])
 await view.reconcile('chat-a')
 assert.deepEqual(view.calls,['request-00','request-01','request-02','request-03'])
 assert.deepEqual(view.removals,[])
})


test('status receipt cleanup warning clears only after the exact recovered ID and preserves archive notice',async()=>{
 const view=fixture('text','old draft',false)
 const first=view.reconcile('chat-a');view.finish();await first
 assert.equal(view.pendingCleanup.value.ids.has('old-request'),true)
 view.pendingSendNotice.value='旧发送回执已归档'
 view.setClearResult(true)
 const second=view.reconcile('chat-a');view.finish();await second
 assert.equal(view.pendingCleanup.value.ids.size,0)
 assert.equal(view.pendingSendNotice.value,'旧发送回执已归档')
})
