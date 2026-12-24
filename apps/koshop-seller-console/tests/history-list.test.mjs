import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import { mergeHistoryConversations, validateHistoryPage } from '../src/utils/history-list.mjs'

test('read-only history pages merge by conversation ID without duplicates', () => {
  const first = [{ id: 131, buyerName: 'newest' }, { id: 82, buyerName: 'middle' }]
  const merged = mergeHistoryConversations(first, [
    { id: 82, buyerName: 'updated' },
    { id: 81, buyerName: 'older' },
    { id: 1, buyerName: 'oldest' },
  ])
  assert.deepEqual(merged.map(item => item.id), [131, 82, 81, 1])
  assert.equal(merged.find(item => item.id === 82).buyerName, 'updated')
})

test('history merge ignores records without stable conversation IDs', () => {
  assert.deepEqual(mergeHistoryConversations([{ buyerName: 'bad' }], [{ id: 2 }]).map(item => item.id), [2])
})

const historyPage=(ids,nextBeforeId,hasMore=true,truncated=false)=>({ok:true,items:ids.map(id=>({id})),pagination:{nextBeforeId,hasMore,truncated}})
test('history accepts sparse empty pages and rejects invalid or non-advancing continuation',()=>{
  assert.deepEqual(validateHistoryPage(historyPage([],121,true,true),621),{items:[],nextBeforeId:121,hasMore:true,truncated:true})
  assert.equal(validateHistoryPage(historyPage([82,81],80),131).nextBeforeId,80)
  assert.equal(validateHistoryPage(historyPage([],80,false),80).hasMore,false)
  for(const page of [
    historyPage([],0),historyPage([81],100),historyPage([81],82,true,true),
    historyPage([131],80),historyPage([81,81],80),historyPage(['81.0'],80),
    historyPage([81],80,false,true),historyPage([81],Number.MAX_SAFE_INTEGER+1),
  ])assert.equal(validateHistoryPage(page,82),null)
  assert.equal(validateHistoryPage(historyPage([81],81,true),82).nextBeforeId,81)
})
test('actual history page clears old search cursor and retries malformed continuation',async()=>{
  const page=readFileSync(new URL('../src/pages/MessageHistoryPage.vue',import.meta.url),'utf8')
  const script=page.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].split('\n').filter(line=>!line.startsWith('import ')).join('\n')
  const {outputText}=ts.transpileModule(script+'\nreturn {load,loadMore,scheduleSearch,keyword,items,hasMore,nextBeforeId,loading,tip}',{compilerOptions:{target:ts.ScriptTarget.ES2022}})
  let response=historyPage([100,99],98),status=200,timer
  const calls=[]
  const fixtureFetch=async url=>{calls.push(new URL(url,'http://fixture.invalid').searchParams);return {ok:status===200,status,json:async()=>response}}
  const instantiate=new Function('ref','onMounted','onBeforeUnmount','mergeHistoryConversations','validateHistoryPage','fetch','window',outputText)
  const state=instantiate(value=>({value}),()=>{},()=>{},mergeHistoryConversations,validateHistoryPage,fixtureFetch,{setTimeout:callback=>{timer=callback;return 1}})
  await state.load()
  assert.deepEqual(state.items.value.map(x=>x.id),[100,99])
  assert.equal(state.nextBeforeId.value,98)
  response=historyPage([],98)
  await state.load(false)
  assert.equal(state.nextBeforeId.value,98)
  assert.equal(state.hasMore.value,true)
  assert.match(state.tip.value,/分页响应异常/)
  response=historyPage([97,96],95)
  await state.load(false)
  assert.equal(calls.at(-1).get('before_id'),'98')
  assert.deepEqual(state.items.value.map(x=>x.id),[100,99,97,96])
  assert.equal(state.nextBeforeId.value,95)
  state.keyword.value='different'
  state.scheduleSearch()
  assert.deepEqual(state.items.value,[])
  assert.equal(state.nextBeforeId.value,0)
  assert.equal(state.hasMore.value,false)
  const before=calls.length;state.loadMore();assert.equal(calls.length,before)
  response=historyPage([10],9)
  timer()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.at(-1).get('keyword'),'different')
  assert.equal(calls.at(-1).has('before_id'),false)
  assert.deepEqual(state.items.value.map(x=>x.id),[10])
  status=403;response={ok:false};await state.load(false)
  assert.deepEqual(state.items.value,[])
  assert.equal(state.nextBeforeId.value,0)
})
