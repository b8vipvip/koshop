import assert from 'node:assert/strict'
import { Readable, PassThrough } from 'node:stream'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { readBodyLimited, readJsonLimited } from '../server/request-body.mjs'

test('reads a bounded request body and preserves bytes', async () => {
  const body = await readBodyLimited(Readable.from([Buffer.from('hello'), Buffer.from(' world')]), 11, 0)
  assert.equal(body.toString(), 'hello world')
})

test('rejects declared oversized uploads before consuming the stream', async () => {
  await assert.rejects(
    readBodyLimited(Readable.from([]), 10, 11),
    error => error.status === 413
  )
})

test('rejects chunked bodies that exceed the limit without buffering the excess', async () => {
  await assert.rejects(
    readBodyLimited(Readable.from([Buffer.alloc(8), Buffer.alloc(8)]), 10, 0),
    error => error.status === 413
  )
})

test('parses JSON, treats an empty body as an empty object, and rejects malformed JSON', async () => {
  assert.deepEqual(await readJsonLimited(Readable.from(['{"ok":true}']), 100), { ok: true })
  assert.deepEqual(await readJsonLimited(Readable.from([]), 100), {})
  await assert.rejects(
    readJsonLimited(Readable.from(['{bad']), 100),
    error => error.status === 400
  )
})

test('rejects non-object JSON and invalid UTF-8 without changing object or body-limit behavior', async () => {
  for (const raw of ['null', '[]', '[{}]', 'true', '42', '"text"']) {
    await assert.rejects(readJsonLimited(Readable.from([raw]), 100), error => error.status === 400, raw)
  }
  await assert.rejects(
    readJsonLimited(Readable.from([Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d])]), 100),
    error => error.status === 400
  )
  assert.deepEqual(await readJsonLimited(Readable.from(['{"message":"你好"}']), 100), { message: '你好' })
  await assert.rejects(readJsonLimited(Readable.from(['{"ok":true}']), 5), error => error.status === 413)
})

test('an oversized chunked upload is rejected before the producer finishes and the socket can send 413',async()=>{
 const stream=new PassThrough()
 let result,early
 const pending=readBodyLimited(stream,10).then(()=>{result='success'},error=>{result=error})
 stream.write(Buffer.alloc(8));stream.write(Buffer.alloc(8))
 await new Promise(resolve=>setImmediate(resolve))
 early=result
 const destroyedEarly=stream.destroyed
 stream.end()
 await pending
 stream.destroy()
 assert.equal(early?.status,413,'the upload must fail without waiting for end')
 assert.equal(early.closeConnection,true)
 assert.equal(destroyedEarly,false,'the HTTP response must still be writable before close')
})
test('BFF sends Connection close on oversized input and leaves other errors unchanged',async()=>{
 const input=await readBodyLimited(Readable.from([]),10,11).catch(error=>error)
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf('const fail='),end=source.indexOf(',query=',start)
 assert.ok(start>=0&&end>start)
 const fail=new Function('json',source.slice(start,end)+';return fail')((_res,status,data,headers)=>({status,data,headers}))
 assert.equal(fail({},input).status,413)
 assert.equal(fail({},input).headers?.connection,'close')
 assert.equal(fail({},{status:400,message:'fixture'}).headers?.connection,undefined)
})

test('HTTP chunked body over limit receives 413 before the request ends', {timeout:5000}, async()=>{
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf('const fail='),end=source.indexOf(',query=',start)
 const fail=new Function('json',source.slice(start,end)+';return fail')((res,status,data,headers)=>{res.writeHead(status,{'content-type':'application/json',...headers});res.end(JSON.stringify(data))})
 const server=http.createServer(async(req,res)=>{
  try{await readBodyLimited(req,10);res.end('unexpected success')}
  catch(error){fail(res,error)}
 })
 let req
 try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const reply=await new Promise((resolve,reject)=>{
   req=http.request({host:'127.0.0.1',port:server.address().port,path:'/',method:'POST'},res=>{
    const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,connection:res.headers.connection,data:JSON.parse(Buffer.concat(chunks))}))
   })
   req.on('error',reject)
   req.setTimeout(1000,()=>req.destroy(Error('413 was not emitted while producer remained open')))
   req.write(Buffer.alloc(8));req.write(Buffer.alloc(8)) // deliberately no end yet
  })
  assert.equal(reply.status,413)
  assert.equal(reply.connection,'close')
  assert.equal(reply.data.ok,false)
 }finally{
  req?.destroy()
  await new Promise(resolve=>server.close(resolve))
 }
})
