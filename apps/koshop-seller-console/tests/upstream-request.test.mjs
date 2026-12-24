import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { once } from 'node:events'
import * as upstream from '../server/upstream-request.mjs'
const {fetchWithTimeout, readJsonWithTimeout,readTextWithTimeout}=upstream

test('passes successful upstream responses through', async () => {
  const response = { ok: true, status: 200 }
  const result = await fetchWithTimeout(async (_url, options) => {
    assert.ok(options.signal)
    return response
  }, 'https://lhc.example/api', {}, 1000)
  assert.equal(result, response)
})

test('converts a stalled upstream request into a 504 timeout', async () => {
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
  })
  await assert.rejects(
    fetchWithTimeout(fetchImpl, 'https://lhc.example/api', {}, 1000),
    error => error.status === 504 && error.code === 'UPSTREAM_TIMEOUT'
  )
})

test('does not disguise unrelated upstream errors as timeouts', async () => {
  await assert.rejects(
    fetchWithTimeout(async () => { throw new Error('connection reset') }, 'https://lhc.example/api', {}, 1000),
    error => error.message === 'connection reset' && error.status === undefined
  )
})

test('propagates timeouts that occur while reading a successful response body', async () => {
  const response = {
    json: async () => {
      const error = new Error('body stalled')
      error.name = 'TimeoutError'
      throw error
    },
  }
  await assert.rejects(
    readJsonWithTimeout(response, {}),
    error => error.status === 504 && error.code === 'UPSTREAM_TIMEOUT'
  )
})

test('normalizes aborted response bodies to 504 and keeps malformed JSON fallback', async () => {
  const aborted = new Error('body aborted')
  aborted.name = 'AbortError'
  await assert.rejects(
    readJsonWithTimeout({ json: async () => { throw aborted } }, null),
    error => error.status === 504 && error.code === 'UPSTREAM_TIMEOUT'
  )
  assert.equal(await readJsonWithTimeout({ json: async () => { throw new SyntaxError('invalid JSON') } }, null), null)
})

test('native upstream JSON response has a bounded byte budget and cancels oversized streams',async()=>{
 let cancelled=false,reads=0
 const body=new ReadableStream({
  pull(controller){reads++;controller.enqueue(new Uint8Array(8));if(reads===5)controller.close()},
  cancel(){cancelled=true}
 })
 await assert.rejects(readJsonWithTimeout(new Response(body),{fallback:true},10),error=>error.status===502&&error.code==='UPSTREAM_RESPONSE_TOO_LARGE')
 assert.equal(cancelled,true)
 assert.ok(reads<5)
 assert.equal(body.locked,false)
})
test('declared oversized response is cancelled without parsing and valid split UTF8 JSON stays exact',async()=>{
 let cancelled=false
 let delayedClose
 const body=new ReadableStream({start(controller){delayedClose=setTimeout(()=>{controller.enqueue(new TextEncoder().encode('{}'));controller.close()},30)},cancel(){cancelled=true;clearTimeout(delayedClose)}})
 await assert.rejects(readJsonWithTimeout(new Response(body,{headers:{'content-length':'100'}}),null,10),error=>error.code==='UPSTREAM_RESPONSE_TOO_LARGE')
 assert.equal(cancelled,true)
 const data=new TextEncoder().encode('{"value":"你好"}')
 const split=new ReadableStream({start(c){c.enqueue(data.slice(0,12));c.enqueue(data.slice(12));c.close()}})
 assert.deepEqual(await readJsonWithTimeout(new Response(split),null,100),{value:'你好'})
 assert.equal(await readTextWithTimeout(new Response('ok'),10),'ok')
})
test('oversized text and aborted streaming response preserve typed failure',async()=>{
 await assert.rejects(async()=>readTextWithTimeout(new Response('0123456789'),5),error=>error.status===502)
 const stream=new ReadableStream({start(controller){controller.error(new DOMException('fixture timeout','TimeoutError'))}})
 await assert.rejects(readJsonWithTimeout(new Response(stream),null,20),error=>error.status===504&&error.code==='UPSTREAM_TIMEOUT')
})


test('configured upstream requests must not forward authenticated operation data through redirects', async () => {
  let unexpected=0
  const other=http.createServer((req,res)=>{unexpected++;req.resume();res.end('{}')})
  const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port}
  const otherUrl=await listen(other)
  let intended=0
  const configured=http.createServer((req,res)=>{
    req.resume()
    if(req.url==='/ok')return res.end('{"ok":true}')
    if(req.url==='/same-target'){unexpected++;return res.end('{}')}
    intended++
    const status=Number(req.url.split('/')[1])
    res.writeHead(status,{location:req.url.endsWith('/same')?'/same-target':otherUrl+'/receiver'})
    res.end()
  })
  try {
    const base=await listen(configured)
    const results=[]
    for(const [status,method,same] of [[301,'GET',false],[302,'GET',true],[303,'POST',false],[307,'POST',false],[308,'POST',true]]){
      const input=base+'/'+status+(same?'/same':'/cross')
      const init={method,redirect:'follow',headers:{authorization:'Bearer synthetic-fixture','x-koshop-operator-id':'123','content-type':'application/json'},...(method==='POST'?{body:'{"fixture":"operation"}'}:{})}
      results.push(await fetchWithTimeout(fetch,input,init,5000).then(()=>false,()=>true))
    }
    assert.equal(intended,5)
    assert.equal(unexpected,0,'redirect destination must never receive requests')
    assert.deepEqual(results,[true,true,true,true,true],'all redirect responses fail closed')
    assert.deepEqual(await readJsonWithTimeout(await fetchWithTimeout(fetch,base+'/ok',{},5000)),{ok:true})
  } finally {
    for(const server of [configured,other]){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve))}
  }
})
