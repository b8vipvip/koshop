import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { canLoadMoreConversations, isConversationScanLimited, mergeConversationItems, conversationRefreshPlan } from '../src/utils/conversation-list.mjs'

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
  assert.ok(page.indexOf('if (!response.ok || !data.ok)')<page.indexOf('displayLimit.value = plan.pageSize'))
  assert.ok(page.includes('items.value = data.items || []'))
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
    'conversationRefreshPlan','canLoadMoreConversations','isConversationScanLimited',
    'fetch','performance','window','document',outputText)
  const state=instantiate(value=>({value}),getter=>({get value(){return getter()}}),()=>{},()=>{},
    conversationRefreshPlan,canLoadMoreConversations,isConversationScanLimited,
    fixtureFetch,{now:()=>now},{setTimeout:()=>1},{hidden:false})
  const success=(ids,limit,truncated=true)=>({status:200,body:{ok:true,items:ids.map(id=>({id})),pagination:{availableTotal:limit,candidateLimit:limit,truncated}}})
  response=success([1,2],100);await state.load()
  assert.deepEqual(state.items.value.map(x=>x.id),[1,2])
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
