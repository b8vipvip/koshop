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

const historyPage=(ids,nextBeforeId,hasMore=true,truncated=hasMore,scanned=truncated?500:ids.length)=>({ok:true,items:ids.map(id=>({id})),pagination:{pageSize:50,scanned,nextBeforeId,hasMore,truncated}})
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
test('history validates scan metadata before accepting exhaustion or cursor advancement',()=>{
  // Valid short sparse page exhausted the raw budget, including zero matches.
  assert.ok(validateHistoryPage(historyPage([],500,true,true,500),1000))
  // True exhaustion can be sparse, but a scanned terminal cursor cannot lie
  // outside the returned range. A zero-scan page retains its requested cursor.
  assert.ok(validateHistoryPage(historyPage([80,79],75,false,false,20),100))
  assert.ok(validateHistoryPage(historyPage([],100,false,false,0),100))
  const fullIds=Array.from({length:50},(_,i)=>900-i)
  assert.ok(validateHistoryPage(historyPage(fullIds,851,true,false,100),1000))
  const malformed=[
    historyPage([80],90,false,false,20), // terminal cursor above returned ID
    historyPage([],90,false,false,0), // empty scan advances cursor
    historyPage([],90,false,false,500), // claims exhaustion at budget
    historyPage([80],75,true,false,25), // short nonterminal without truncation
    historyPage(fullIds,800,true,false,100), // continuation skips unseen matches
    historyPage(fullIds,851,true,false,50), // no extra row was scanned
    historyPage([80,79],75,false,false,1), // more matches than scanned
    historyPage([79,80],75,false,false,20), // out of raw cursor order
    {...historyPage([80],75,false,false,20),pagination:{nextBeforeId:75,hasMore:false,truncated:false}},
    {...historyPage([80],75,false,false,20),pagination:{...historyPage([],75,false,false,20).pagination,pageSize:100}},
  ]
  for(const page of malformed)assert.equal(validateHistoryPage(page,1000),null)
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
  response=historyPage([97],98,false,false,5)
  await state.load(false)
  assert.equal(state.nextBeforeId.value,98)
  assert.equal(state.hasMore.value,true)
  assert.deepEqual(state.items.value.map(x=>x.id),[100,99])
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

function historyRouteFixture(){
 const page=readFileSync(new URL('../src/pages/MessageHistoryPage.vue',import.meta.url),'utf8')
 const script=page.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].split('\n').filter(line=>!line.startsWith('import ')).join('\n')
 const {outputText}=ts.transpileModule(script+'\nreturn {load,loadMore,scheduleSearch,keyword,items,hasMore,nextBeforeId,loading,loadingMore,tip}',{compilerOptions:{target:ts.ScriptTarget.ES2022}})
 const calls=[],timers=new Map();let sequence=0
 const fetch=(url,options)=>new Promise(resolve=>calls.push({url,signal:options.signal,resolve}))
 const instantiate=new Function('ref','onMounted','onBeforeUnmount','mergeHistoryConversations','validateHistoryPage','fetch','window','clearTimeout',outputText)
 const state=instantiate(value=>({value}),()=>{},()=>{},mergeHistoryConversations,validateHistoryPage,fetch,
  {setTimeout:(callback,ms)=>{timers.set(++sequence,{callback,ms});return sequence}},id=>timers.delete(id))
 return {state,calls,timers}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve))
async function seedHistory(f){
 const p=f.state.load()
 f.calls[0].resolve({ok:true,status:200,json:async()=>historyPage([100,99],98)})
 await p
}
test('history confirmed read denial clears loaded details before a denied body can hang',async()=>{
 const f=historyRouteFixture();await seedHistory(f)
 const p=f.state.load(false)
 let readBody=false,cancelled=false
 f.calls[1].resolve({ok:false,status:403,body:{cancel:async()=>{cancelled=true}},json:()=>{readBody=true;return new Promise(()=>{})}})
 await flush()
 assert.deepEqual(f.state.items.value,[])
 assert.equal(f.state.nextBeforeId.value,0)
 assert.equal(f.state.loadingMore.value,false)
 assert.equal(readBody,false,'Definitive authority status must not depend on a response body')
 assert.equal(cancelled,true,'Unused denied response stream must be cancelled')
 await p
})
test('history fetch and response body deadline releases retry slot without losing existing cursor',async()=>{
 for(const stage of ['fetch','body']){
  const f=historyRouteFixture();await seedHistory(f)
  const p=f.state.load(false)
  if(stage==='body')f.calls[1].resolve({ok:true,status:200,json:()=>new Promise(()=>{})})
  await flush()
  const deadline=[...f.timers.values()].find(x=>x.ms>=10000)
  assert.ok(deadline,'Each history load needs a bounded deadline including body')
  deadline.callback()
  await p
  assert.equal(f.calls[1].signal.aborted,true)
  assert.equal(f.state.loadingMore.value,false)
  assert.deepEqual(f.state.items.value.map(x=>x.id),[100,99])
  assert.equal(f.state.nextBeforeId.value,98)
  assert.match(f.state.tip.value,/超时/)
  const retry=f.state.load(false)
  assert.match(f.calls[2].url,/before_id=98/)
  f.calls[2].resolve({ok:true,status:200,json:async()=>historyPage([97],97,false)})
  await retry
  assert.deepEqual(f.state.items.value.map(x=>x.id),[100,99,97])
  assert.equal(f.timers.size,0)
 }
})
test('history stale denial after search cannot clear newly authorized results',async()=>{
 const f=historyRouteFixture();await seedHistory(f)
 const old=f.state.load(false)
 f.state.keyword.value='new filter';f.state.scheduleSearch()
 const search=[...f.timers.values()].find(x=>x.ms===180)
 search.callback()
 f.calls[2].resolve({ok:true,status:200,json:async()=>historyPage([50],50,false)})
 await flush()
 assert.equal(f.calls[1].signal.aborted,true)
 f.calls[1].resolve({ok:false,status:403,json:async()=>({ok:false})});await old
 assert.deepEqual(f.state.items.value.map(x=>x.id),[50])
 assert.equal(f.state.nextBeforeId.value,50)
 assert.equal(f.state.tip.value,'')
})
test('history temporary availability error keeps the last authorized page and cursor',async()=>{
 const f=historyRouteFixture();await seedHistory(f)
 const p=f.state.load(false)
 f.calls[1].resolve({ok:false,status:503,json:async()=>({ok:false,message:'暂不可用'})});await p
 assert.deepEqual(f.state.items.value.map(x=>x.id),[100,99])
 assert.equal(f.state.nextBeforeId.value,98)
 assert.equal(f.state.hasMore.value,true)
 assert.equal(f.state.loadingMore.value,false)
 assert.equal(f.timers.size,0)
 assert.equal(f.state.tip.value,'暂不可用')
})

test('malformed conversation row presentation fields must never turn a history response into a render failure',()=>{
 const page=historyPage([10],10,false)
 page.items[0].buyerName=123
 assert.equal(validateHistoryPage(page),null)
 page.items[0]={id:10,buyerName:'fixture',avatar:'',unreadCount:0,isOnline:false}
 assert.equal(validateHistoryPage(page).items[0].id,10)
 page.items[0].isOnline='false'
 assert.equal(validateHistoryPage(page),null)
})
