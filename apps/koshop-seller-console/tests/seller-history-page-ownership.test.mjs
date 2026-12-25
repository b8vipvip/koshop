import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import * as loaderModule from '../src/utils/conversation-loader.mjs'
const {validateSellerMessagePage,isSellerConversationReadDenied}=loaderModule
function fixture(){
 const source=readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
 const start=source.indexOf('async function load(force'),end=source.indexOf('async function send(',start)
 const script=stripTypeScriptTypes(source.slice(start,end))
 const route={value:{chatId:'101'}},readOnly={value:false},initialLoaded={value:true},lastMessageId={value:10},messages={value:[{id:10}]}
 const hasOlder={value:true},loadingOlder={value:false},error={value:''},conversation={value:{id:101}}
 const calls=[]
 const fetch=(url,init)=>new Promise((resolve,reject)=>calls.push({url,init,resolve,reject}))
 const appendMessages=incoming=>{messages.value=[...messages.value,...incoming];lastMessageId.value=messages.value.at(-1).id}
 const conversationLoader={load:()=>new Promise((resolve,reject)=>calls.push({resolve,reject})),cancel(){}}
 const authorizedDraftChat={value:'101'},state={stops:0,nav:[],sellerCurrent:true},picker={value:'orders'},choices={value:[{id:99}]},nextChoicePage={value:2},quickPage={value:true},more={value:true},keyword={value:'private'},readInFlight=new Map()
 const navigate=path=>{state.nav.push(path);route.value={chatId:undefined}}
 const api=new Function('route','readOnly','initialLoaded','lastMessageId','messages','hasOlder','loadingOlder','error','conversation','fetch','appendMessages','conversationLoader','window','document','scrollY','scrollTo','nextTick','clearTimeout','mergeMessages','latestMessageId','nearBottom','presentTail','validateSellerMessagePage','isSellerConversationReadDenied','navigate','state','picker','choices','nextChoicePage','quickPage','more','keyword','readInFlight','authorizedDraftChat','isSellerPageCurrent',
  'let readViewGeneration=0,pollController,olderController,oldestFetchedMessageId=10,lastRead=9;function stop(){state.stops++;pollController?.abort();olderController?.abort();pollController=undefined;olderController=undefined;loadingOlder.value=false;}'+script+';return {load,pollNewer,loadOlder,setFetchedBoundary(id){oldestFetchedMessageId=id},advanceView(){readViewGeneration++;pollController?.abort();olderController?.abort();pollController=undefined;olderController=undefined;loadingOlder.value=false}}')(
  route,readOnly,initialLoaded,lastMessageId,messages,hasOlder,loadingOlder,error,conversation,fetch,appendMessages,conversationLoader,
  {setTimeout:()=>1},{documentElement:{scrollHeight:100}},0,()=>{},async()=>{},()=>{},(older,current)=>[...older,...current],m=>m.at(-1)?.id||0,()=>false,()=>{},validateSellerMessagePage,isSellerConversationReadDenied,navigate,state,picker,choices,nextChoicePage,quickPage,more,keyword,readInFlight,authorizedDraftChat,()=>state.sellerCurrent)
 return {...api,route,readOnly,messages,hasOlder,lastMessageId,error,calls,conversation,state,picker,choices,nextChoicePage,initialLoaded,authorizedDraftChat}
}
function page(mode,items,overrides={}){
 return {ok:true,items,pagination:{mode,limit:mode==='newer'?100:50,hasOlder:false,hasMore:false,nextBeforeId:mode==='newer'?null:items[0]?.id??null,nextAfterId:items.at(-1)?.id??10,...overrides}}
}
async function resolve(call,value){call.resolve({ok:true,json:async()=>value})}
test('polling and older loading preserve messages and cursors on invalid explicit pagination',async()=>{
 const f=fixture(),p=f.pollNewer()
 await resolve(f.calls[0],page('newer',[{id:9}]))
 await p
 assert.deepEqual(f.messages.value,[{id:10}])
 assert.equal(f.lastMessageId.value,10)
 assert.match(f.error.value,/分页返回异常/)
 const older=f.loadOlder()
 await resolve(f.calls[1],page('older',[],{hasOlder:true,nextAfterId:0}))
 await older
 assert.equal(f.hasOlder.value,true)
 assert.deepEqual(f.messages.value,[{id:10}])
 assert.match(f.error.value,/分页返回异常/)
})
test('valid next and earlier pages preserve real cursor semantics',async()=>{
 const f=fixture(),p=f.pollNewer()
 await resolve(f.calls[0],page('newer',[{id:11}]))
 await p
 assert.deepEqual(f.messages.value,[{id:10},{id:11}])
 assert.equal(f.lastMessageId.value,11)
 const older=f.loadOlder()
 await resolve(f.calls[1],page('older',[{id:8},{id:9}]))
 await older
 assert.deepEqual(f.messages.value,[{id:8},{id:9},{id:10},{id:11}])
 assert.equal(f.hasOlder.value,false)
})
for(const method of ['load','pollNewer','loadOlder']){
 test(method+' late non-abort error from earlier A view does not overwrite reopened A',async()=>{
 const f=fixture(),p=f[method]()
 f.route.value={chatId:'202'};f.advanceView()
 f.route.value={chatId:'101'};f.advanceView();f.error.value='new view status'
 f.calls[0].reject(new Error('late failure'))
 await p
 assert.equal(f.error.value,'new view status')
 })
}


test('older committed replay cannot skip unseen rows below the fetched backward page',async()=>{
 const f=fixture();f.setFetchedBoundary(100);f.messages.value=[{id:20},{id:100}]
 const first=f.loadOlder()
 assert.match(f.calls[0].url,/before_id=100/)
 const firstIds=Array.from({length:50},(_,i)=>({id:50+i}))
 await resolve(f.calls[0],page('older',firstIds,{hasOlder:true}))
 await first
 const second=f.loadOlder()
 assert.match(f.calls[1].url,/before_id=50/)
 await resolve(f.calls[1],page('older',[{id:21},{id:22}]))
 await second
 assert.ok(f.messages.value.some(x=>x.id===99))
 assert.ok(f.messages.value.some(x=>x.id===21))
 assert.equal(f.hasOlder.value,false)
})

test('initial seller snapshot retains concurrent committed row but does not advance past fetched server boundary',async()=>{
 const f=fixture(),pending=f.load(true)
 f.messages.value=[{id:99}]
 f.calls[0].resolve({chatId:'101',conversation:{id:101},messages:[{id:10}],messagePagination:{hasOlder:false,nextBeforeId:10,nextAfterId:10}})
 await pending
 assert.deepEqual(f.messages.value.map(x=>x.id).sort((a,b)=>a-b),[10,99])
 assert.equal(f.lastMessageId.value,10)
 assert.equal(f.authorizedDraftChat.value,'101')
})

test('current definitive read denial discards old chat and prevents late page from restoring it',async()=>{
 for(const method of ['pollNewer','loadOlder','load']){
  for(const status of [401,403,404]){
   const f=fixture(),p=f[method]()
   if(method==='load')f.calls[0].reject(Object.assign(Error('denied'),{status}))
   else f.calls[0].resolve({ok:false,status,json:()=>{throw Error('denial body must not be read')}})
   await p
   assert.deepEqual(f.messages.value,[])
   assert.deepEqual(f.conversation.value,{})
   assert.deepEqual(f.choices.value,[])
   assert.equal(f.hasOlder.value,false)
   assert.equal(f.initialLoaded.value,false)
   assert.equal(f.authorizedDraftChat.value,'')
   assert.deepEqual(f.state.nav,['/messages'])
   assert.equal(f.state.stops,1)
  }
 }
 const f=fixture(),late=f.loadOlder(),poll=f.pollNewer()
 f.calls[1].resolve({ok:false,status:404,json:async()=>({ok:false})});await poll
 assert.equal(f.calls[0].init.signal.aborted,true)
 f.calls[0].resolve({ok:true,json:async()=>page('older',[{id:9}])});await late
 assert.deepEqual(f.messages.value,[])
})
test('503 keeps current conversation and old denial cannot dismiss a reopened conversation',async()=>{
 const f=fixture(),poll=f.pollNewer()
 f.calls[0].resolve({ok:false,status:503,json:async()=>({ok:false})});await poll
 assert.deepEqual(f.messages.value,[{id:10}]);assert.deepEqual(f.state.nav,[])
 const old=f.pollNewer();f.route.value={chatId:'202'};f.advanceView();f.route.value={chatId:'101'};f.advanceView()
 f.calls[1].resolve({ok:false,status:404,json:async()=>({ok:false})});await old
 assert.deepEqual(f.messages.value,[{id:10}]);assert.deepEqual(f.state.nav,[])
})

test('denied read-only detail returns to the authorized history list',async()=>{
 const f=fixture();f.readOnly.value=true
 const older=f.loadOlder()
 f.calls[0].resolve({ok:false,status:404,json:async()=>({ok:false})});await older
 assert.deepEqual(f.messages.value,[])
 assert.deepEqual(f.state.nav,['/messages/history'])
})
