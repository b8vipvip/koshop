import assert from 'node:assert/strict'
import test from 'node:test'
import * as module from '../src/utils/publicChatMessages.mjs'
const {latestPublicChatMessageId,mergePublicChatMessages,validatePublicChatPage}=module

test('incremental buyer chat polling merges messages once and preserves chronological order', () => {
  const initial = [{ id: 8, content: 'eight' }, { id: 10, content: 'ten' }]
  const merged = mergePublicChatMessages(initial, [
    { id: 10, content: 'ten-updated' },
    { id: 11, content: 'eleven' },
    { id: 9, content: 'nine' },
  ])
  assert.deepEqual(merged.map(message => message.id), [8, 9, 10, 11])
  assert.equal(merged.find(message => message.id === 10).content, 'ten-updated')
  assert.equal(latestPublicChatMessageId(merged), 11)
})

test('empty or malformed message IDs do not advance the incremental cursor', () => {
  assert.equal(latestPublicChatMessageId([]), 0)
  assert.equal(latestPublicChatMessageId([{ id: 'bad' }, { content: 'no id' }, { id: 12 }]), 12)
  assert.deepEqual(mergePublicChatMessages([{ content: 'no id' }], [{ id: 1 }]).map(x => x.id), [1])
})


test('public page cursor uses only actual fetched boundaries, including empty newer response',()=>{
 const data={ok:true,items:[{id:11},{id:12}],pagination:{hasOlder:false,hasMore:false,nextBeforeId:11,nextAfterId:12}}
 assert.equal(validatePublicChatPage(data,{mode:'newer',limit:100,cursor:10}).nextCursor,12)
 assert.equal(validatePublicChatPage({ok:true,items:[],pagination:{hasOlder:false,hasMore:false,nextBeforeId:null,nextAfterId:0}},{mode:'newer',limit:100,cursor:12}).nextCursor,12)
 assert.throws(()=>validatePublicChatPage({...data,pagination:{...data.pagination,nextAfterId:50}},{mode:'newer',limit:100,cursor:10}))
 assert.throws(()=>validatePublicChatPage(data,{mode:'newer',limit:100,cursor:11}))
})
