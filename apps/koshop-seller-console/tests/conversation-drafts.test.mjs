import {loadVerifiedDraftsAtomic,editVerifiedDraftAtomic} from '../src/utils/verified-conversation-draft-store.mjs'
import {fixtureDraftIndexedDB} from './fixture-draft-indexeddb.mjs'
import {createSellerTextDraftReceipts} from '../src/utils/seller-text-draft-receipts.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import { getConversationDraft, loadConversationDrafts, persistConversationDrafts, setConversationDraft, loadVerifiedConversationDrafts, persistVerifiedConversationDrafts, validVerifiedDraftScope, hasUnverifiedConversationDrafts } from '../src/utils/conversation-drafts.mjs'

test('drafts stay isolated by conversation and can be cleared independently', () => {
  let drafts = setConversationDraft(new Map(), 'chat-a', 'A 的未发送内容')
  drafts = setConversationDraft(drafts, 'chat-b', 'B 的未发送内容')

  assert.equal(getConversationDraft(drafts, 'chat-a'), 'A 的未发送内容')
  assert.equal(getConversationDraft(drafts, 'chat-b'), 'B 的未发送内容')

  drafts = setConversationDraft(drafts, 'chat-a', '')
  assert.equal(getConversationDraft(drafts, 'chat-a'), '')
  assert.equal(getConversationDraft(drafts, 'chat-b'), 'B 的未发送内容')
})

test('draft storage is bounded and evicts the oldest inactive conversation', () => {
  let drafts = new Map()
  for (let id = 1; id <= 101; id++) {
    drafts = setConversationDraft(drafts, id, `draft-${id}`)
  }

  assert.equal(drafts.size, 100)
  assert.equal(getConversationDraft(drafts, 1), '')
  assert.equal(getConversationDraft(drafts, 2), 'draft-2')
  assert.equal(getConversationDraft(drafts, 101), 'draft-101')
})

test('message detail binds the composer to the active conversation draft', () => {
  const page = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  assert.ok(page.includes(':key="String(route.chatId || \'\')"'))
  assert.ok(page.includes(':draft="currentDraft"'))
  assert.ok(page.includes('@draft-change="saveComposerDraft"'))
  assert.ok(page.includes('const currentDraft = computed(() => composerAvailable.value?getConversationDraft('))
})


class DraftStorage {
  values = new Map()
  getItem(key) { return this.values.get(key) ?? null }
  setItem(key, value) { this.values.set(key, value) }
  removeItem(key) { this.values.delete(key) }
}

test('conversation drafts survive reload through bounded persistent storage', () => {
  const storage = new DraftStorage()
  let drafts = setConversationDraft(new Map(), 'chat-persist', '断线后需要继续确认的回复')
  assert.equal(persistConversationDrafts(drafts, storage), true)
  const afterReload = loadConversationDrafts(storage)
  assert.equal(getConversationDraft(afterReload, 'chat-persist'), '断线后需要继续确认的回复')
  drafts = setConversationDraft(afterReload, 'chat-persist', '')
  persistConversationDrafts(drafts, storage)
  assert.equal(getConversationDraft(loadConversationDrafts(storage), 'chat-persist'), '')
})


test('conversation drafts are isolated by seller username', () => {
  const storage = new DraftStorage()
  const alice = setConversationDraft(new Map(), 'chat-shared', 'Alice 的未发送内容')
  const bob = setConversationDraft(new Map(), 'chat-shared', 'Bob 的未发送内容')
  persistConversationDrafts(alice, storage, 'alice')
  persistConversationDrafts(bob, storage, 'bob')
  assert.equal(getConversationDraft(loadConversationDrafts(storage, 'alice'), 'chat-shared'), 'Alice 的未发送内容')
  assert.equal(getConversationDraft(loadConversationDrafts(storage, 'bob'), 'chat-shared'), 'Bob 的未发送内容')
})

test('editing a numeric conversation keeps it newest even after a reload', () => {
  const storage = new DraftStorage()
  let drafts = loadConversationDrafts(storage)
  for (let id = 1; id <= 100; id++) drafts = setConversationDraft(drafts, id, `draft-${id}`)
  drafts = setConversationDraft(drafts, 1, 'recently edited')
  persistConversationDrafts(drafts, storage)
  drafts = setConversationDraft(loadConversationDrafts(storage), 101, 'new draft')
  assert.equal(getConversationDraft(drafts, 1), 'recently edited')
  assert.equal(getConversationDraft(drafts, 2), '')
  assert.equal(getConversationDraft(drafts, 101), 'new draft')
})

test('a newly typed low numeric ID survives when the draft list is full', () => {
  const storage = new DraftStorage()
  let drafts = loadConversationDrafts(storage)
  for (let id = 2; id <= 101; id++) drafts = setConversationDraft(drafts, id, `draft-${id}`)
  drafts = setConversationDraft(drafts, 1, 'just typed')
  assert.equal(getConversationDraft(drafts, 1), 'just typed')
  assert.equal(getConversationDraft(drafts, 2), '')
})

test('legacy seller records without explicit order are still readable', () => {
  const storage = new DraftStorage()
  storage.setItem('koshop:seller-conversation-drafts:v1:alice', JSON.stringify({
    savedAt: Date.now(), drafts: { 9: 'nine', 4: 'four' },
  }))
  const drafts = loadConversationDrafts(storage, 'alice')
  assert.equal(getConversationDraft(drafts, 9), 'nine')
  assert.equal(getConversationDraft(drafts, 4), 'four')
})


test('verified immutable scopes are disjoint even for the same displayed seller and never touch old keys',()=>{
 const storage=new DraftStorage(),a='a'.repeat(64),b='b'.repeat(64)
 const old=setConversationDraft(new Map(),'same','unverified old draft')
 persistConversationDrafts(old,storage,'same-seller')
 storage.setItem('koshop:seller-conversation-drafts:v1',JSON.stringify({savedAt:Date.now(),drafts:{same:'unscoped draft'}}))
 persistVerifiedConversationDrafts(setConversationDraft(new Map(),'same','principal A'),a,storage)
 persistVerifiedConversationDrafts(setConversationDraft(new Map(),'same','principal B'),b,storage)
 assert.equal(getConversationDraft(loadVerifiedConversationDrafts(a,storage),'same'),'principal A')
 assert.equal(getConversationDraft(loadVerifiedConversationDrafts(b,storage),'same'),'principal B')
 assert.equal(hasUnverifiedConversationDrafts('same-seller',storage),true)
 assert.ok(storage.getItem('koshop:seller-conversation-drafts:v1'))
 assert.ok(storage.getItem('koshop:seller-conversation-drafts:v1:same-seller').includes('unverified old draft'))
 const before=[...storage.values]
 for(const bad of [null,'same-seller',a+String.fromCharCode(10),a.toUpperCase(),{},'']){
  assert.equal(validVerifiedDraftScope(bad),false)
  assert.deepEqual(loadVerifiedConversationDrafts(bad,storage),new Map())
  assert.equal(persistVerifiedConversationDrafts(old,bad,storage),false)
 }
 assert.deepEqual([...storage.values],before)
})

function actualDraftBindingFixture(storage,scope='b'.repeat(64),indexedDB=fixtureDraftIndexedDB(),requireRead=false){
 const source=readFileSync(new URL('../src/pages/MessageDetailPage.vue',import.meta.url),'utf8')
 const slice=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end))
 const script=stripTypeScriptTypes('let readViewGeneration=0;'+slice('const pageSeller =','const keyword =')+slice('async function flushDraftWrites(','async function settleSellerTextDraft(')+slice('async function load(force','async function pollNewer('))
 const owner={scope,requests:{}},state={current:true,owner:null,read:null,sends:[],uploads:[]}
 let resolve
 const waiting=new Promise(done=>resolve=done)
 const auth={current:()=>state.owner,get:()=>waiting,rejectResponse:()=>{state.owner=null;return true}}
 const route={value:{chatId:'same'}}
 const deps={conversationLoader:{load:id=>state.read(id)},nearBottom:()=>true,conversation:{value:{}},messages:{value:[]},mergeMessages:(_old,list)=>list,
   hasOlder:{value:false},lastMessageId:{value:0},oldestFetchedMessageId:null,initialLoaded:{value:false},error:{value:''},presentTail:()=>{},
   isSellerConversationReadDenied:status=>[401,403,404].includes(status),closeDeniedRead:()=>state.close(),
   send:(text,done)=>{state.sends.push(text);done(true)},upload:(file,done)=>{state.uploads.push(file);done()},
   currentUser:{value:{username:'same-seller'}},captureSellerLoginAttempt:()=>()=>state.current,
   createSellerVerifiedPendingIdentity:()=>auth,ref:value=>({value}),computed:fn=>({get value(){return fn()}}),readOnly:{value:false},
   route,getConversationDraft,setConversationDraft,validVerifiedDraftScope,
   loadConversationDrafts:(_storage,scope)=>loadConversationDrafts(storage,scope),
   persistConversationDrafts:(drafts,_storage,scope)=>persistConversationDrafts(drafts,storage,scope),
   loadVerifiedDraftsAtomic:(scope,opts)=>loadVerifiedDraftsAtomic(scope,{...opts,indexedDB,storage}),
   editVerifiedDraftAtomic:(scope,id,value,opts)=>editVerifiedDraftAtomic(scope,id,value,{...opts,indexedDB,storage}),
   hasUnverifiedConversationDrafts:name=>hasUnverifiedConversationDrafts(name,storage),
   sellerTextDrafts:createSellerTextDraftReceipts()
 }
 const view=new Function(...Object.keys(deps),script+`;return {currentDraft,draftsByConversation,pendingIdentity,saveDraft,currentDraftConflict,resolveDraftConflict,
   ensureDraftOwner:typeof ensureDraftOwner==='function'?ensureDraftOwner:async()=>{},
   draftAvailable:typeof draftAvailable!=='undefined'?draftAvailable:{value:true},
   draftScopeNotice:typeof draftScopeNotice!=='undefined'?draftScopeNotice:{value:''},
   authorizedDraftChat:typeof authorizedDraftChat!=='undefined'?authorizedDraftChat:{value:''},
   composerAvailable:typeof composerAvailable!=='undefined'?composerAvailable:draftAvailable,
   saveComposerDraft:typeof saveComposerDraft!=='undefined'?saveComposerDraft:value=>saveDraft(route.value.chatId,value),
   sendAuthorized:typeof sendAuthorized!=='undefined'?sendAuthorized:send,
   uploadAuthorized:typeof uploadAuthorized!=='undefined'?uploadAuthorized:upload,
   load,changeGeneration:()=>readViewGeneration++}`)(...Object.values(deps))
 state.close=()=>{view.authorizedDraftChat.value='';view.changeGeneration()}
 return {...view,state,indexedDB,authorize(){state.owner=owner;resolve(owner);if(!requireRead)view.authorizedDraftChat.value=route.value.chatId},
   navigate(id){view.authorizedDraftChat.value='';route.value.chatId=id;view.changeGeneration()},owner}
}
test('actual seller page cannot reveal same-name legacy draft before exact authority and only persists verified scope',async()=>{
 const storage=new DraftStorage(),a='a'.repeat(64),b='b'.repeat(64)
 const record=content=>setConversationDraft(new Map(),'same',content)
 persistConversationDrafts(record('previous same-name seller'),storage,'same-seller')
 persistVerifiedConversationDrafts(record('principal A draft'),a,storage)
 persistVerifiedConversationDrafts(record('principal B draft'),b,storage)
 const view=actualDraftBindingFixture(storage,b)
 assert.equal(view.currentDraft.value,'','No username-based draft may be rendered before authority')
 assert.equal(view.draftAvailable.value,false)
 await view.saveDraft('same','unverified input')
 assert.equal(getConversationDraft(loadVerifiedConversationDrafts(b,storage),'same'),'principal B draft')
 const pending=view.ensureDraftOwner();view.authorize();await pending
 assert.equal(view.draftAvailable.value,true)
 assert.equal(view.currentDraft.value,'principal B draft')
 assert.match(view.draftScopeNotice.value,/旧版草稿.*保留/)
 await view.saveDraft('same','B edit')
 assert.equal(getConversationDraft(await loadVerifiedDraftsAtomic(b,{indexedDB:view.indexedDB,storage}),'same'),'B edit')
 assert.equal(getConversationDraft(loadVerifiedConversationDrafts(b,storage),'same'),'principal B draft','Verified v2 is a preserved migration shadow')
 assert.equal(getConversationDraft(loadVerifiedConversationDrafts(a,storage),'same'),'principal A draft')
 assert.ok(storage.getItem('koshop:seller-conversation-drafts:v1:same-seller').includes('previous same-name seller'))
 assert.equal(view.pendingIdentity.rejectResponse({status:409},view.owner),true)
 assert.equal(view.currentDraft.value,'')
 assert.equal(view.draftAvailable.value,false)
 await view.saveDraft('same','stale input')
 assert.equal(getConversationDraft(await loadVerifiedDraftsAtomic(b,{indexedDB:view.indexedDB,storage}),'same'),'B edit')
})
test('delayed draft identity response after account replacement never loads or persists old data',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64)
 persistVerifiedConversationDrafts(setConversationDraft(new Map(),'same','private old account fixture'),scope,storage)
 const view=actualDraftBindingFixture(storage,scope),pending=view.ensureDraftOwner()
 view.state.current=false;view.authorize();await pending
 assert.equal(view.currentDraft.value,'');assert.equal(view.draftAvailable.value,false)
 await view.saveDraft('same','stale edit')
 assert.equal(getConversationDraft(loadVerifiedConversationDrafts(scope,storage),'same'),'private old account fixture')
})

test('actual page coalesces rapid edits and persists distinct chat changes against latest transaction',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64)
 const view=actualDraftBindingFixture(storage,scope),ready=view.ensureDraftOwner();view.authorize();await ready
 const release=view.indexedDB.hold()
 const first=view.saveDraft('same','first A')
 const newer=view.saveDraft('same','latest A')
 const other=view.saveDraft('other-chat','new B')
 release();await Promise.all([first,newer,other])
 const durable=await loadVerifiedDraftsAtomic(scope,{indexedDB:view.indexedDB,storage})
 assert.equal(durable.get('same'),'latest A')
 assert.equal(durable.get('other-chat'),'new B')
})
test('queued seller draft write is rejected after authority reset without touching verified old data',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64)
 persistVerifiedConversationDrafts(setConversationDraft(new Map(),'same','old verified'),scope,storage)
 const view=actualDraftBindingFixture(storage,scope),ready=view.ensureDraftOwner();view.authorize();await ready
 const release=view.indexedDB.hold(),write=view.saveDraft('same','unverified later input')
 assert.equal(view.pendingIdentity.rejectResponse({status:409},view.owner),true)
 release();assert.equal(await write,false)
 assert.equal((await loadVerifiedDraftsAtomic(scope,{indexedDB:view.indexedDB,storage})).get('same'),'old verified')
 assert.equal(view.currentDraft.value,'')
})

test('actual seller pages keep stale same-chat edits and require a fresh explicit decision',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64),indexedDB=fixtureDraftIndexedDB()
 persistVerifiedConversationDrafts(setConversationDraft(new Map(),'same','initial'),scope,storage)
 const a=actualDraftBindingFixture(storage,scope,indexedDB),b=actualDraftBindingFixture(storage,scope,indexedDB)
 for(const view of [a,b]){const ready=view.ensureDraftOwner();view.authorize();await ready}
 assert.equal(await a.saveDraft('same','A edit'),true)
 assert.equal(await b.saveDraft('same','B edit'),false)
 assert.equal(b.currentDraft.value,'B edit');assert.equal(b.currentDraftConflict.value,'A edit')
 assert.equal(await b.saveDraft('same','B newer'),false)
 assert.equal((await loadVerifiedDraftsAtomic(scope,{indexedDB,storage})).get('same'),'A edit')
 assert.equal(await a.saveDraft('same','A newer'),true)
 assert.equal(await b.resolveDraftConflict('overwrite'),false)
 assert.equal(b.currentDraftConflict.value,'A newer');assert.equal(b.currentDraft.value,'B newer')
 assert.equal(await b.resolveDraftConflict('overwrite'),true)
 assert.equal(b.currentDraftConflict.value,undefined)
 assert.equal((await loadVerifiedDraftsAtomic(scope,{indexedDB,storage})).get('same'),'B newer')
 assert.equal(await a.saveDraft('same','A stale'),false)
 assert.equal(a.currentDraftConflict.value,'B newer')
 assert.equal(await a.resolveDraftConflict('adopt'),true)
 assert.equal(a.currentDraft.value,'B newer');assert.equal(a.currentDraftConflict.value,undefined)
})
test('an edit during conflict resolution survives and revoked owner cannot show or resolve conflict',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64),indexedDB=fixtureDraftIndexedDB()
 const a=actualDraftBindingFixture(storage,scope,indexedDB),b=actualDraftBindingFixture(storage,scope,indexedDB)
 for(const view of [a,b]){const ready=view.ensureDraftOwner();view.authorize();await ready}
 await a.saveDraft('same','A');await b.saveDraft('same','B')
 const release=indexedDB.hold(),decision=b.resolveDraftConflict('adopt')
 await b.saveDraft('same','B even newer');release()
 assert.equal(await decision,false)
 assert.equal(b.currentDraft.value,'B even newer');assert.equal(b.currentDraftConflict.value,'A')
 const release2=indexedDB.hold(),overwrite=b.resolveDraftConflict('overwrite')
 assert.equal(b.pendingIdentity.rejectResponse({status:409},b.owner),true)
 release2();assert.equal(await overwrite,false)
 assert.equal(b.currentDraftConflict.value,undefined);assert.equal(b.currentDraft.value,'')
 assert.equal((await loadVerifiedDraftsAtomic(scope,{indexedDB,storage})).get('same'),'A')
})

test('verified seller identity alone never reveals or edits a revoked conversation draft before exact authorized read',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64),indexedDB=fixtureDraftIndexedDB()
 persistVerifiedConversationDrafts(setConversationDraft(new Map(),'same','previously permitted sensitive draft'),scope,storage)
 const view=actualDraftBindingFixture(storage,scope,indexedDB,true),ready=view.ensureDraftOwner()
 view.authorize();await ready
 assert.equal(view.draftAvailable.value,true,'Seller principal is verified independently')
 assert.equal(view.currentDraft.value,'','Conversation read must be authorized before rendering a previously accessible draft')
 assert.equal(view.composerAvailable.value,false)
 assert.equal(await view.saveComposerDraft('unverified input'),false)
 const outcomes=[];view.sendAuthorized('unverified message',result=>outcomes.push(result));view.uploadAuthorized({},()=>outcomes.push('done'))
 assert.deepEqual(outcomes,[false,'done']);assert.deepEqual(view.state.sends,[]);assert.deepEqual(view.state.uploads,[])
 const result=id=>({chatId:id,conversation:{id},messages:[],messagePagination:{hasOlder:false,nextBeforeId:null,nextAfterId:0}})
 view.state.read=async()=>{throw Object.assign(new Error('forbidden'),{status:403})}
 await view.load(true);assert.equal(view.currentDraft.value,'')
 view.state.read=async()=>result('other')
 await view.load(true);assert.equal(view.currentDraft.value,'','A mismatched read is not an authority grant')
 view.state.read=async()=>result('same')
 await view.load(true);assert.equal(view.currentDraft.value,'previously permitted sensitive draft')
 assert.equal(view.composerAvailable.value,true)
 let resolve
 view.navigate('other');view.state.read=()=>new Promise(done=>resolve=done);const late=view.load(true)
 view.navigate('same');resolve(result('other'));await late
 assert.equal(view.currentDraft.value,'','A delayed prior route cannot reauthorize the current draft')
 view.state.read=async()=>result('same')
 await view.load(true);assert.equal(view.currentDraft.value,'previously permitted sensitive draft')
 view.state.read=async()=>{throw Object.assign(new Error('forbidden'),{status:403})}
 await view.load(true);assert.equal(view.currentDraft.value,'');assert.equal(view.composerAvailable.value,false)
 assert.equal((await loadVerifiedDraftsAtomic(scope,{indexedDB,storage})).get('same'),'previously permitted sensitive draft','Denied read never destroys stored draft')
})
test('a conflict choice in flight cannot overwrite after conversation permission is denied',async()=>{
 const storage=new DraftStorage(),scope='b'.repeat(64),indexedDB=fixtureDraftIndexedDB()
 const a=actualDraftBindingFixture(storage,scope,indexedDB),b=actualDraftBindingFixture(storage,scope,indexedDB)
 for(const view of [a,b]){const ready=view.ensureDraftOwner();view.authorize();await ready}
 await a.saveComposerDraft('A');await b.saveComposerDraft('B')
 assert.equal(b.currentDraftConflict.value,'A')
 const release=indexedDB.hold(),decision=b.resolveDraftConflict('overwrite')
 b.state.read=async()=>{throw Object.assign(new Error('denied'),{status:403})}
 await b.load(true)
 release();assert.equal(await decision,false)
 assert.equal(b.currentDraft.value,'');assert.equal(b.currentDraftConflict.value,undefined)
 assert.equal((await loadVerifiedDraftsAtomic(scope,{indexedDB,storage})).get('same'),'A')
})
