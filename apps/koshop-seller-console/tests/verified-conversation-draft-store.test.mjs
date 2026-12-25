import test from 'node:test'
import assert from 'node:assert/strict'
import {fixtureDraftIndexedDB} from './fixture-draft-indexeddb.mjs'
import {loadVerifiedDraftsAtomic,editVerifiedDraftAtomic} from '../src/utils/verified-conversation-draft-store.mjs'
import {persistVerifiedConversationDrafts,loadVerifiedConversationDrafts,setConversationDraft} from '../src/utils/conversation-drafts.mjs'
const scope='a'.repeat(64),other='b'.repeat(64),now=1000000000
const storage=()=>{
 const data=new Map()
 return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value))}
}
const seed=(s,id,content)=>s.setItem('koshop:seller-conversation-drafts:v2:verified:'+scope,JSON.stringify({savedAt:now,drafts:{[id]:content},order:[id]}))
test('actual legacy whole-map stale snapshots clobber a different chat while authoritative edits preserve both',async()=>{
 const s=storage(),indexedDB=fixtureDraftIndexedDB(),options={storage:s,indexedDB,now:()=>Date.now()}
 persistVerifiedConversationDrafts(new Map([['chat-a','original']]),scope,s)
 const a=loadVerifiedConversationDrafts(scope,s),b=loadVerifiedConversationDrafts(scope,s)
 persistVerifiedConversationDrafts(setConversationDraft(a,'chat-a','new A'),scope,s)
 persistVerifiedConversationDrafts(setConversationDraft(b,'chat-b','reply B'),scope,s)
 assert.equal(loadVerifiedConversationDrafts(scope,s).get('chat-a'),'original','Original actual whole-map write loses A')
 await Promise.all([loadVerifiedDraftsAtomic(scope,options),loadVerifiedDraftsAtomic(scope,options)])
 await Promise.all([editVerifiedDraftAtomic(scope,'chat-a','new A',options),editVerifiedDraftAtomic(scope,'chat-b','reply B2',options)])
 const merged=await loadVerifiedDraftsAtomic(scope,options)
 assert.deepEqual([...merged],[['chat-a','new A'],['chat-b','reply B2']])
 assert.equal(loadVerifiedConversationDrafts(scope,s).get('chat-a'),'original','Verified v2 migration shadow stays unchanged')
})
test('clearing exact chat and editing a different one never revives v2 shadow or crosses immutable scope',async()=>{
 const s=storage(),indexedDB=fixtureDraftIndexedDB(),options={storage:s,indexedDB,now:()=>now}
 seed(s,'chat-a','old shadow')
 s.setItem('koshop:seller-conversation-drafts:v1:someone','unverified old text')
 assert.equal((await loadVerifiedDraftsAtomic(scope,options)).get('chat-a'),'old shadow')
 await Promise.all([editVerifiedDraftAtomic(scope,'chat-a','',options),editVerifiedDraftAtomic(scope,'chat-b','fresh',options)])
 seed(s,'chat-a','late old v2 edit')
 assert.deepEqual([...await loadVerifiedDraftsAtomic(scope,options)],[['chat-b','fresh']])
 assert.deepEqual([...await loadVerifiedDraftsAtomic(other,options)],[])
 assert.ok(s.getItem('koshop:seller-conversation-drafts:v1:someone'))
 assert.ok(s.getItem('koshop:seller-conversation-drafts:v2:verified:'+scope).includes('late old v2 edit'))
})
test('pending stale account transaction cannot commit and an unreadable initial legacy row is not adopted',async()=>{
 const s=storage(),indexedDB=fixtureDraftIndexedDB(),options={storage:s,indexedDB,now:()=>now}
 s.setItem('koshop:seller-conversation-drafts:v2:verified:'+scope,'invalid')
 await assert.rejects(loadVerifiedDraftsAtomic(scope,options),e=>e.code==='DRAFT_STORAGE_UNAVAILABLE')
 seed(s,'chat-a','original')
 assert.equal((await loadVerifiedDraftsAtomic(scope,options)).get('chat-a'),'original')
 const release=indexedDB.hold(),controller=new AbortController()
 const pending=editVerifiedDraftAtomic(scope,'chat-a','wrong account',{...options,signal:controller.signal})
 controller.abort();release()
 await assert.rejects(pending,e=>e.name==='AbortError')
 assert.equal((await loadVerifiedDraftsAtomic(scope,{...options,storage:null})).get('chat-a'),'original','Initialized state never reimports unavailable v2')
})
test('draft transaction storage is bounded, preserves recent edit order and rejects clock rollback',async()=>{
 const s=storage(),indexedDB=fixtureDraftIndexedDB(),options={storage:s,indexedDB,now:()=>now}
 for(let i=1;i<=100;i++)await editVerifiedDraftAtomic(scope,i,'draft '+i,options)
 await editVerifiedDraftAtomic(scope,1,'recent',options)
 await editVerifiedDraftAtomic(scope,101,'new',options)
 const map=await loadVerifiedDraftsAtomic(scope,options)
 assert.equal(map.size,100);assert.equal(map.get('1'),'recent');assert.equal(map.has('2'),false);assert.equal(map.get('101'),'new')
 await assert.rejects(loadVerifiedDraftsAtomic(scope,{...options,now:()=>now-1}),e=>e.code==='DRAFT_STORAGE_UNAVAILABLE')
 assert.equal((await loadVerifiedDraftsAtomic(scope,options)).get('1'),'recent')
})

test('same-chat stale draft edit cannot overwrite another document without exact rechecked choice',async()=>{
 const s=storage(),indexedDB=fixtureDraftIndexedDB(),options={storage:s,indexedDB,now:()=>now}
 await editVerifiedDraftAtomic(scope,'same','initial',options)
 const [a,b]=await Promise.all([loadVerifiedDraftsAtomic(scope,options),loadVerifiedDraftsAtomic(scope,options)])
 await editVerifiedDraftAtomic(scope,'same','A edited',{...options,expectedContent:a.get('same')})
 await assert.rejects(editVerifiedDraftAtomic(scope,'same','B edited',{...options,expectedContent:b.get('same')}),
   e=>e.code==='DRAFT_CONFLICT'&&e.savedContent==='A edited')
 assert.equal((await loadVerifiedDraftsAtomic(scope,options)).get('same'),'A edited')
 await assert.rejects(editVerifiedDraftAtomic(scope,'same','',{...options,expectedContent:'initial'}),
   e=>e.code==='DRAFT_CONFLICT'&&e.savedContent==='A edited')
 // Conflicting edits to the same chat need a fresh explicit decision;
 // different chats and convergent values are not falsely blocked.
 await editVerifiedDraftAtomic(scope,'other-chat','unrelated',{...options,expectedContent:''})
 await editVerifiedDraftAtomic(scope,'same','A edited',{...options,expectedContent:'initial'})
 await editVerifiedDraftAtomic(scope,'same','B edited',{...options,expectedContent:'A edited'})
 assert.deepEqual([...await loadVerifiedDraftsAtomic(scope,options)],[['other-chat','unrelated'],['same','B edited']])
})
