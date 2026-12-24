import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { canLoadMoreConversations, isConversationScanLimited, mergeConversationItems, conversationRefreshPlan, validateLiveConversationPage } from '../src/utils/conversation-list.mjs'

test('poll refresh merges conversations without duplicates and keeps pinned rows first', () => {
  const merged = mergeConversationItems(
    [{ id: 1, lastMessageTime: 100, isPinned: false }, { id: 2, lastMessageTime: 200, isPinned: false }],
    [{ id: 1, lastMessageTime: 300, isPinned: true }, { id: 3, lastMessageTime: 250, isPinned: false }]
  )
  assert.deepEqual(merged.map(item => item.id), [1, 3, 2])
  assert.equal(merged.length, 3)
  assert.equal(merged[0].lastMessageTime, 300)
})

test('load more continues expanding a bounded sparse filter scan', () => {
  assert.equal(canLoadMoreConversations({ availableTotal: 18, displayLimit: 100, truncated: true, candidateLimit: 100 }), true)
  assert.equal(canLoadMoreConversations({ availableTotal: 140, displayLimit: 100, truncated: false, candidateLimit: 500 }), true)
  assert.equal(canLoadMoreConversations({ availableTotal: 80, displayLimit: 100, truncated: false, candidateLimit: 500 }), false)
})

test('a scan-limit notice appears only after the 500-candidate ceiling is reached', () => {
  assert.equal(isConversationScanLimited({ availableTotal: 40, displayLimit: 100, truncated: true, candidateLimit: 500 }), true)
  assert.equal(isConversationScanLimited({ availableTotal: 40, displayLimit: 100, truncated: true, candidateLimit: 300 }), false)
  assert.equal(isConversationScanLimited({ availableTotal: 140, displayLimit: 100, truncated: true, candidateLimit: 500 }), false)
})

test('inbox requests are cancelled or invalidated on filter changes and unmount', () => {
  const page = readFileSync(new URL('../src/pages/MessagesPage.vue', import.meta.url), 'utf8')
  assert.ok(page.includes('active?.abort()'))
  assert.ok(page.includes('controller.signal.aborted || active !== controller'))
  assert.ok(page.includes('for (const controller of flagControllers) controller.abort()'))
  assert.ok(page.includes('onBeforeUnmount(() =>'))
  assert.ok(page.includes("query.set('poll', '1')"))
  assert.ok(page.includes('@click="loadMore"'))
})

test('same-second activity uses the latest message ID before the conversation ID', () => {
  const merged = mergeConversationItems(
    [
      { id: 1, lastMessageTime: 100, lastMessageId: 10 },
      { id: 2, lastMessageTime: 100, lastMessageId: 20 },
      { id: 4, lastMessageTime: 100, lastMessageId: 0 },
      { id: 5, lastMessageTime: 100, lastMessageId: 0 },
    ],
    [{ id: 1, lastMessageTime: 100, lastMessageId: 30 }],
  )
  assert.deepEqual(merged.map(item => item.id), [1, 2, 5, 4])
})

test('default poll remains a complete 100-item window; expanded and broad views do bounded full refresh',()=>{
  assert.deepEqual(conversationRefreshPlan({background:true,now:1}),{pageSize:100,poll:true,expanded:false})
  assert.deepEqual(conversationRefreshPlan({displayLimit:200,now:1}),{pageSize:200,poll:false,expanded:true})
  assert.equal(conversationRefreshPlan({background:true,displayLimit:200,now:9999,lastExpandedAt:0}),null)
  assert.deepEqual(conversationRefreshPlan({background:true,displayLimit:200,now:10000,lastExpandedAt:0}),{pageSize:200,poll:false,expanded:true})
  for(const view of [{keyword:'Buyer'},{tab:'important'},{filter:'closed'},{filter:'starred'}]){
    assert.equal(conversationRefreshPlan({background:true,...view,now:9999,lastExpandedAt:0}),null)
    assert.deepEqual(conversationRefreshPlan({background:true,...view,now:10000,lastExpandedAt:0}),{pageSize:100,poll:false,expanded:true})
  }
  assert.equal(conversationRefreshPlan({displayLimit:900}).pageSize,500)
})
test('inbox replaces authorized snapshot and commits requested expansion only after success',()=>{
  const page=readFileSync(new URL('../src/pages/MessagesPage.vue',import.meta.url),'utf8')
  assert.ok(!page.includes('mergeConversationItems(items.value'))
  assert.ok(page.indexOf('if (!verified) throw')<page.indexOf('displayLimit.value = verified.pageSize'))
  assert.ok(page.includes('items.value = verified.items'))
  assert.ok(page.includes('[401,403,404].includes(response.status)'))
  assert.ok(page.includes('if (denied) resetPagination()'))
  assert.ok(page.includes('await load(false, Math.min(500, displayLimit.value + 100))'))
})

test('actual inbox script keeps expansion retryable and replaces revoked or absent rows',async()=>{
  const page=readFileSync(new URL('../src/pages/MessagesPage.vue',import.meta.url),'utf8')
  const script=page.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
    .split('\n').filter(line=>!line.startsWith('import ')).join('\n')
  const {outputText}=ts.transpileModule(script+'\nreturn {load,loadMore,items,displayLimit,availableTotal,tip}',{compilerOptions:{target:ts.ScriptTarget.ES2022}})
  let now=0, response
  const calls=[]
  const fixtureFetch=async url=>{
    calls.push(new URL(url,'http://fixture.invalid').searchParams)
    const current=response
    return {ok:current.status===200,status:current.status,json:async()=>current.body}
  }
  const instantiate=new Function('ref','computed','onMounted','onBeforeUnmount',
    'conversationRefreshPlan','canLoadMoreConversations','isConversationScanLimited','validateLiveConversationPage',
    'fetch','performance','window','document',outputText)
  const state=instantiate(value=>({value}),getter=>({get value(){return getter()}}),()=>{},()=>{},
    conversationRefreshPlan,canLoadMoreConversations,isConversationScanLimited,validateLiveConversationPage,
    fixtureFetch,{now:()=>now},{setTimeout:()=>1},{hidden:false})
  const success=(ids,limit,truncated=true)=>({status:200,body:{ok:true,items:ids.map(id=>({id})),pagination:{page:1,pageSize:limit,total:ids.length,availableTotal:ids.length,candidateLimit:limit,truncated}}})
  response=success([1,2],100);await state.load()
  assert.deepEqual(state.items.value.map(x=>x.id),[1,2])
  // A nominal HTTP200 must not wipe a valid snapshot or commit an
  // expansion when the body/page contract is incomplete or inconsistent.
  for(const bad of [
    {ok:true,items:[]},
    {...success([1,2],100).body,items:null},
    {...success([1,2],100).body,items:[{id:1},{id:'1'}]},
    {...success([1,2],100).body,items:[{id:1,buyerName:123},{id:2}]},
    {...success([1,2],100).body,pagination:{...success([1,2],100).body.pagination,pageSize:200}},
    {...success([1,2],100).body,pagination:{...success([1,2],100).body.pagination,availableTotal:'2'}},
    {...success([1,2],100).body,pagination:{...success([1,2],100).body.pagination,availableTotal:3}},
    {...success([1,2],100).body,pagination:{...success([1,2],100).body.pagination,truncated:'false'}},
  ]){
    response={status:200,body:bad};await state.load(true)
    assert.deepEqual(state.items.value.map(x=>x.id),[1,2])
    assert.equal(state.availableTotal.value,2)
    assert.equal(state.displayLimit.value,100)
    assert.match(state.tip.value,/分页响应异常/)
  }
  response={status:200,body:success([1,2],100).body};await state.loadMore()
  assert.equal(state.displayLimit.value,100,'Wrong expansion page must not be committed')
  response=success([2],100);await state.load(true)
  assert.equal(calls.at(-1).get('poll'),'1')
  assert.deepEqual(state.items.value.map(x=>x.id),[2])
  response={status:500,body:{ok:false,message:'fixture failure'}};await state.loadMore()
  assert.equal(calls.at(-1).get('pageSize'),'200')
  assert.equal(state.displayLimit.value,100)
  assert.deepEqual(state.items.value.map(x=>x.id),[2])
  response=success([2,3],200);await state.loadMore()
  assert.equal(calls.at(-1).get('pageSize'),'200')
  assert.equal(state.displayLimit.value,200)
  assert.deepEqual(state.items.value.map(x=>x.id),[2,3])
  now=9999;const before=calls.length;await state.load(true);assert.equal(calls.length,before)
  now=10000;response=success([3],200,false);await state.load(true)
  assert.equal(calls.at(-1).get('pageSize'),'200')
  assert.equal(calls.at(-1).has('poll'),false)
  assert.deepEqual(state.items.value.map(x=>x.id),[3])
  response={status:403,body:{ok:false,message:'fixture revoked'}};await state.load()
  assert.deepEqual(state.items.value,[])
  assert.equal(state.displayLimit.value,100)
})

test('live snapshot accepts bounded sparse and expanded server windows but rejects invalid numeric metadata',()=>{
 const plan={pageSize:100,poll:false}
 const ids=Array.from({length:100},(_,i)=>({id:i+1,buyerName:'fixture',isOnline:false,unreadCount:0}))
 const expanded={ok:true,items:ids,pagination:{page:1,pageSize:100,total:90,availableTotal:150,candidateLimit:500,truncated:true}}
 assert.equal(validateLiveConversationPage(expanded,plan).items.length,100,'Independent native total may change concurrently; snapshot bounds are authoritative')
 assert.equal(validateLiveConversationPage(expanded,{pageSize:100,poll:true}),null,'Normal polling cannot substitute a wider candidate scan')
 const sparse={ok:true,items:[],pagination:{page:1,pageSize:100,total:120,availableTotal:0,candidateLimit:500,truncated:true}}
 assert.deepEqual(validateLiveConversationPage(sparse,plan).items,[])
 const empty={ok:true,items:[],pagination:{page:1,pageSize:100,total:0,availableTotal:0,candidateLimit:100,truncated:false}}
 assert.equal(validateLiveConversationPage(empty,{pageSize:100,poll:true}).availableTotal,0)
 for(const patch of [{total:NaN},{candidateLimit:501},{candidateLimit:99},{availableTotal:501},{page:2},{truncated:1}]){
  assert.equal(validateLiveConversationPage({...empty,pagination:{...empty.pagination,...patch}},plan),null)
 }
 const invalid={...empty,items:[{id:'01'}],pagination:{...empty.pagination,availableTotal:1}}
 assert.equal(validateLiveConversationPage(invalid,plan),null)
})
