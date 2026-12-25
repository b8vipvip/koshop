import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {createSellerTextDraftReceipts} from '../src/utils/seller-text-draft-receipts.mjs'

test('exact committed receipt retires only captured draft and fences racing retry',()=>{
 const s=createSellerTextDraftReceipts(),rev=s.revision('chat')
 s.remember('chat','scope','old-id',rev,'same')
 assert.equal(s.retry('chat','scope',rev,'same'),'old-id')
 assert.equal(s.settle('chat','scope','old-id','same','same'),'clear-draft')
 assert.equal(s.notConfirmed('chat',rev),false)
 assert.equal(s.remember('chat','scope','replacement',rev,'same'),false)
 s.edit('chat')
 assert.equal(s.notConfirmed('chat',s.revision('chat')),true)
})
test('new identical draft, missing ownership, wrong receipt and other scope remain isolated',()=>{
 const s=createSellerTextDraftReceipts(),rev=s.revision(7)
 s.remember(7,'scope','old',rev,'same')
 assert.equal(s.settle(7,'scope','old','wrong','same'),'mismatch')
 assert.equal(s.known(7,'scope').requestId,'old')
 assert.equal(s.settle(7,'other','old','same','same'),'retain-token')
 assert.equal(s.settle(9,'scope','older','same','same'),'retain-token')
 s.edit(7);s.edit(7)
 assert.equal(s.settle(7,'scope','old','same','same'),'clear-token')
 assert.equal(s.known(7,'scope'),null)
})
test('bounded draft revision eviction never resurrects previous ownership',()=>{
 const s=createSellerTextDraftReceipts(),rev=s.revision(7)
 s.remember(7,'scope','old',rev,'same')
 s.edit(7)
 for(let i=1;i<400;i++)s.edit('other-'+i)
 assert.notEqual(s.revision(7),rev)
 assert.equal(s.settle(7,'scope','old','same','same'),'clear-token')
})

function composerFixture(){
 const file=readFileSync(new URL('../src/components/ChatComposer.vue',import.meta.url),'utf8')
 const src=file.split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm,'')
 const listeners=new WeakMap(),emitted=[]
 const ref=value=>{
   let current=value;const obj={get value(){return current},set value(next){if(next!==current){current=next;for(const fn of listeners.get(obj)??[])fn(next)}}};return obj
 }
 const watch=(target,fn)=>{if(typeof target!=='object')return;const list=listeners.get(target)??[];list.push(fn);listeners.set(target,list)}
 const deps={ref,watch,onBeforeUnmount:()=>{},defineProps:()=>({draft:''}),defineEmits:()=> (event,...args)=>emitted.push({event,args}),defineExpose:()=>{},
   window:{setTimeout:()=>1},setTimeout:()=>1,clearTimeout:()=>{},MessageSquare:{},Smile:{},Plus:{},Camera:{},Image:{},ShoppingBag:{},ClipboardList:{},Video:{}}
 const result=new Function(...Object.keys(deps),stripTypeScriptTypes(src)+';return {send,replace,text,isComposing:typeof isComposing!=="undefined"?isComposing:{value:false},handleEnter:typeof handleEnter!=="undefined"?handleEnter:event=>{event.preventDefault();send()}}')(...Object.values(deps))
 return {...result,emitted}
}
test('actual composer A-to-B-to-A edit is not erased by old direct acknowledgement',()=>{
 const c=composerFixture();c.replace('same');c.send()
 const sent=c.emitted.find(e=>e.event==='send')
 c.replace('other');c.replace('same');sent.args[1](true)
 assert.equal(c.text.value,'same')
 c.send();const newer=c.emitted.filter(e=>e.event==='send').at(-1)
 newer.args[1](true)
 assert.equal(c.text.value,'')
})

function reconcileFixture({owned=false,edited=false,wrong=false,saveFailed=false}={}){
 const file=readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
 const slice=(a,b)=>file.slice(file.indexOf(a),file.indexOf(b))
 const src=stripTypeScriptTypes(slice('async function settleSellerTextDraft(', 'function abortOperations(')+slice('async function reconcilePendingSends(', 'async function previewArchivedPending('))
 const s=createSellerTextDraftReceipts(),state={draft:'same'},clears=[],messages=[],notice={value:''},pendingCleanup={value:{ids:new Set(),overflow:false}}
 if(owned)s.remember('chat','scope','receipt',s.revision('chat'),'same')
 if(edited)s.edit('chat')
 const owner={scope:'scope',requests:{listPendingIdempotencyKeys:()=>[{action:'text',requestId:'receipt'}],clearIdempotencyKeyByRequestId:()=>{clears.push(state.draft);return true}}}
 const deps={sellerTextDrafts:s,getConversationDraft:()=>state.draft,draftsByConversation:{value:{}},saveDraft:(_id,value)=>{s.edit('chat');state.draft=value;if(saveFailed)return false;s.markPersisted('chat',s.revision('chat'));return true},
   readViewGeneration:1,isSellerPageCurrent:()=>true,readOnly:{value:false},route:{value:{chatId:'chat'}},
   pendingStatusSweep:{begin:()=>({remaining:()=>12000,select:x=>x,advance(){},finish(){}})},
   pendingIdentity:{current:()=>owner,rejectResponse:()=>false},pendingSendNotice:notice,pendingCleanup,recordSellerCleanupResult:()=>{},
   isCommittedSellerMessage:()=>true,appendMessages:items=>messages.push(...items),
   fetch:async()=>({ok:true,json:async()=>({ok:true,status:'committed',message:{type:'text',content:wrong?'wrong':'same'}})})}
 const api=new Function(...Object.keys(deps),src+';return {reconcilePendingSends}')(...Object.values(deps))
 return {...api,state,clears,messages,notice}
}
test('actual seller background receipt preserves unknown same draft, settles exact one before clear, and rejects wrong text',async()=>{
 const unknown=reconcileFixture();await unknown.reconcilePendingSends('chat')
 assert.equal(unknown.state.draft,'same');assert.deepEqual(unknown.clears,[]);assert.match(unknown.notice.value,/归属未知/)
 const known=reconcileFixture({owned:true});await known.reconcilePendingSends('chat')
 assert.equal(known.state.draft,'');assert.deepEqual(known.clears,[''])
 const edited=reconcileFixture({owned:true,edited:true});await edited.reconcilePendingSends('chat')
 assert.equal(edited.state.draft,'same');assert.deepEqual(edited.clears,['same'])
 const wrong=reconcileFixture({owned:true,wrong:true});await wrong.reconcilePendingSends('chat')
 assert.deepEqual(wrong.clears,[]);assert.deepEqual(wrong.messages,[]);assert.match(wrong.notice.value,/不匹配/)
})

test('confirmed receipt retains durable send token when authoritative draft retirement fails',async()=>{
 const f=reconcileFixture({owned:true,saveFailed:true})
 await f.reconcilePendingSends('chat')
 assert.equal(f.state.draft,'','Memory reflects confirmed original draft')
 assert.deepEqual(f.clears,[],'Do not release token while disk may still expose old draft')
 assert.equal(f.messages.length,1,'Committed receipt may still be shown')
 await f.reconcilePendingSends('chat')
 assert.deepEqual(f.clears,[],'Failed draft persistence fence survives subsequent status polls')
})

test('seller composer never sends stale text or prevents IME candidate confirmation',()=>{
 const c=composerFixture();c.replace('previous committed input')
 const enter=({isComposing=false,keyCode=13}={})=>{
   let prevented=false;c.handleEnter({isComposing,keyCode,preventDefault(){prevented=true}});return prevented
 }
 assert.equal(enter({isComposing:true}),false,'Native IME Enter must not be prevented')
 assert.equal(c.emitted.filter(e=>e.event==='send').length,0)
 assert.equal(enter({keyCode:229}),false,'Browser IME compatibility event must not send')
 c.isComposing.value=true
 assert.equal(enter(),false,'Tracked composition must cover browsers without an event flag')
 c.send()
 assert.equal(c.emitted.filter(e=>e.event==='send').length,0,'Submit/button must not send while composition is active')
 c.isComposing.value=false;c.replace('最终中文消息')
 assert.equal(enter(),true)
 assert.equal(c.emitted.filter(e=>e.event==='send').length,1)
 assert.equal(c.emitted.find(e=>e.event==='send').args[0],'最终中文消息')
 const source=readFileSync(new URL('../src/components/ChatComposer.vue',import.meta.url),'utf8')
 assert.match(source,/@compositionstart="isComposing=true"/)
 assert.match(source,/@compositionend="isComposing=false"/)
 assert.match(source,/@keydown.enter.exact="handleEnter"/)
 assert.doesNotMatch(source,/@keydown.enter.exact.prevent="send"/)
})
