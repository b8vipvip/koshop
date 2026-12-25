import assert from 'node:assert/strict'
import test from 'node:test'
import {captureSellerArchivedCandidate,rememberSellerArchivedCandidate,releaseSellerArchivedPending,sellerArchivedPreviewQuery,sellerArchivedPreviewMessage} from '../src/utils/seller-archived-pending-resolution.mjs'
const scope='a'.repeat(64),otherScope='b'.repeat(64)
const record={action:'text',requestId:'synthetic-archive-request-0001'}
const archive={ok:true,status:'archived',messageId:'9007199254740993'}
const candidate=captureSellerArchivedCandidate(record,archive,scope)
test('only exact canonical current-owned native pointer can present archive resolution; no lossy numeric identity',()=>{
 assert.equal(candidate.messageId,'9007199254740993')
 for(const messageId of [undefined,null,0,9007199254740992,'0007','-1','9223372036854775808','1e3',' 7']){
  assert.equal(captureSellerArchivedCandidate(record,{...archive,messageId},scope),null)
 }
 assert.equal(captureSellerArchivedCandidate(record,{ok:true,status:'not_found',messageId:'7'},scope),null)
 assert.equal(captureSellerArchivedCandidate(record,{ok:false,status:'archived',messageId:'7'},scope),null)
 assert.equal(captureSellerArchivedCandidate(record,archive,'invalid'),null)
})
test('explicit reviewed archive resolution rechecks exact archived pointer and retires local identity only',async()=>{
 const events=[]
 const ret=await releaseSellerArchivedPending({
  candidate,ownerScope:scope,isCurrent:()=>true,hasPending:()=>true,
  confirmReviewed:c=>{events.push(['confirm',c.messageId]);return true},
  readStatus:async c=>{events.push(['read',c.requestId]);return archive},
  clearExact:c=>{events.push(['clear',c.requestId]);return true}
 })
 assert.equal(ret,'released')
 assert.deepEqual(events,[['confirm',archive.messageId],['read',record.requestId],['clear',record.requestId]])
})
test('cancel, unknown, changed/missing pointer and scope mismatch preserve original pending record',async()=>{
 for(const choice of ['cancel','unknown','pointer','missing','scope','cleanup']){
  let reads=0,clears=0,confirms=0
  const ret=await releaseSellerArchivedPending({
   candidate,ownerScope:choice==='scope'?otherScope:scope,isCurrent:()=>true,hasPending:()=>true,
   confirmReviewed:()=>{confirms++;return choice!=='cancel'},
   readStatus:async()=>{reads++;return choice==='unknown'?{ok:true,status:'not_found'}:choice==='pointer'?{...archive,messageId:'7'}:choice==='missing'?{ok:true,status:'archived'}:archive},
   clearExact:()=>{clears++;return choice!=='cleanup'}
  })
  assert.equal(ret,choice==='cancel'?'cancelled':choice==='cleanup'?'cleanup_unconfirmed':'unverified')
  assert.equal(clears,choice==='cleanup'?1:0)
  if(choice==='cancel'||choice==='scope')assert.equal(reads,0)
  if(choice==='scope')assert.equal(confirms,0)
 }
})
test('seller/view switch or vanished exact pending record during delayed recheck cannot clear',async()=>{
 for(const changed of ['view','record']){
  let current=true,pending=true,release,clears=0
  const ret=releaseSellerArchivedPending({
   candidate,ownerScope:scope,isCurrent:()=>current,hasPending:()=>pending,confirmReviewed:()=>true,
   readStatus:()=>new Promise(r=>{release=r}),clearExact:()=>{clears++;return true}
  })
  if(changed==='view')current=false;else pending=false
  release(archive)
  assert.equal(await ret,'stale');assert.equal(clears,0)
 }
})
test('review queue capacity does not permanently hide later candidates: after exact retirement another can enter',()=>{
 const map=new Map(),second=captureSellerArchivedCandidate({...record,requestId:'synthetic-archive-request-0002'},archive,scope)
 assert.equal(rememberSellerArchivedCandidate(map,candidate,1),true)
 assert.equal(rememberSellerArchivedCandidate(map,second,1),false)
 map.delete(candidate.requestId)
 assert.equal(rememberSellerArchivedCandidate(map,second,1),true)
 assert.equal(map.size,1)
})


test('read-only preview uses exact preceding cursor and one row, then verifies exact native seller message and action',()=>{
 assert.equal(sellerArchivedPreviewQuery(candidate).toString(),'after_id=9007199254740992&limit=1')
 const safe=captureSellerArchivedCandidate(record,{...archive,messageId:'7'},scope)
 const item={id:7,sender:'seller',type:'text',content:'review me'}
 assert.equal(sellerArchivedPreviewMessage(safe,{ok:true,items:[item]}),item)
 for(const items of [[{...item,id:8}],[item,item],[{...item,sender:'buyer'}],[{...item,type:'image'}],[]]){
  assert.equal(sellerArchivedPreviewMessage(safe,{ok:true,items}),null)
 }
 assert.equal(sellerArchivedPreviewMessage(candidate,{ok:true,items:[{...item,id:9007199254740992}]}),null)
})
