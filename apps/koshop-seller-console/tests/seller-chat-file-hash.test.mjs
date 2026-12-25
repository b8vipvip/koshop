import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { assertSellerPreparedFile, sha256SellerChatFile } from '../src/utils/sellerChatFileHash.mjs'

class ControlledReader extends EventTarget {
  readyState=0
  result=null
  aborts=0
  readAsArrayBuffer(){this.readyState=1}
  finish(bytes){this.result=bytes;this.readyState=2;this.dispatchEvent(new Event('load'))}
  abort(){this.aborts++;this.readyState=2;this.dispatchEvent(new Event('abort'))}
}
const bytes = new Uint8Array([0, 255, 42, 9])
const file = new Blob([bytes])
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))

test('source SHA256 preserves the original bytes and exact hexadecimal identity',async()=>{
 const reader=new ControlledReader()
 const hashing=sha256SellerChatFile(file,undefined,{createReader:()=>reader})
 reader.finish(bytes.buffer)
 assert.equal(await hashing,createHash('sha256').update(bytes).digest('hex'))
})

test('aborted parent stops native read and never starts crypto',async()=>{
 const reader=new ControlledReader(), parent=new AbortController()
 let digestCalls=0
 const hashing=sha256SellerChatFile(file,parent.signal,{createReader:()=>reader,digest:()=>{digestCalls++}})
 parent.abort()
 await assert.rejects(hashing,{name:'AbortError'})
 assert.equal(reader.aborts,1)
 reader.finish(bytes.buffer)
 assert.equal(digestCalls,0)
})

test('stalled native read times out and aborts the reader',async()=>{
 const reader=new ControlledReader()
 const hashing=sha256SellerChatFile(file,undefined,{createReader:()=>reader,timeoutMs:30})
 await assert.rejects(hashing,{name:'TimeoutError'})
 assert.equal(reader.aborts,1)
})

test('a stalled digest shares the original deadline and late rejection is consumed',async()=>{
 const reader=new ControlledReader()
 let rejectDigest, enteredDigest
 const entered=new Promise(resolve=>{enteredDigest=resolve})
 const hashing=sha256SellerChatFile(file,undefined,{createReader:()=>reader,timeoutMs:60,digest:()=>{
  enteredDigest()
  return new Promise((_resolve,reject)=>{rejectDigest=reject})
 }})
 const failure=assert.rejects(hashing,{name:'TimeoutError'})
 reader.finish(bytes.buffer)
 await entered
 await failure
 assert.equal(reader.aborts,0)
 rejectDigest(Error('late crypto exception'))
 await sleep(0)
})

test('parent abort while digest runs prevents a late successful digest',async()=>{
 const reader=new ControlledReader(), parent=new AbortController()
 let resolveDigest
 const hashing=sha256SellerChatFile(file,parent.signal,{createReader:()=>reader,digest:()=>new Promise(resolve=>{resolveDigest=resolve})})
 reader.finish(bytes.buffer)
 await Promise.resolve()
 assert.equal(typeof resolveDigest,'function')
 parent.abort()
 await assert.rejects(hashing,{name:'AbortError'})
 resolveDigest(new ArrayBuffer(32))
 await sleep(0)
})

test('incomplete file read is rejected without hashing or using an invented identity',async()=>{
 const reader=new ControlledReader()
 let digestCalls=0
 const hashing=sha256SellerChatFile(file,undefined,{createReader:()=>reader,digest:()=>{digestCalls++}})
 reader.finish(new ArrayBuffer(2))
 await assert.rejects(hashing,/读取不完整/)
 assert.equal(digestCalls,0)
})

test('already-aborted scope and excessive source size never create a reader',async()=>{
 const parent=new AbortController();parent.abort()
 const createReader=()=>assert.fail('unexpected native reader')
 await assert.rejects(sha256SellerChatFile(file,parent.signal,{createReader}),{name:'AbortError'})
 await assert.rejects(sha256SellerChatFile({size:50*1024*1024+1},undefined,{createReader}),/不能超过/)
})


test('invalid or empty source sizes are rejected before native read; prepared limits match server',async()=>{
 const createReader=()=>assert.fail('unexpected native reader')
 for(const size of [0,-1,NaN,Infinity,1.5]){
  await assert.rejects(sha256SellerChatFile({size},undefined,{createReader}),/文件大小无效/)
 }
 assert.doesNotThrow(()=>assertSellerPreparedFile({size:10*1024*1024},'image'))
 assert.doesNotThrow(()=>assertSellerPreparedFile({size:50*1024*1024},'video'))
 assert.throws(()=>assertSellerPreparedFile({size:10*1024*1024+1},'image'),/10MB/)
 assert.throws(()=>assertSellerPreparedFile({size:50*1024*1024+1},'video'),/50MB/)
})
