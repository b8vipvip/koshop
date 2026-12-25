import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

test('context distinguishes stalled body from invalid JSON', { timeout: 12000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'koshop-context-'))
  const sessionFile = path.join(dir, 'sessions.json')
  const sessionId = randomUUID()
  await writeFile(sessionFile, JSON.stringify({
    [sessionId]: {
      username: 'fixture', lhcOperatorId: 1, dujiaoToken: 'fixture-only',
      createdAt: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    },
  }))
  let orderRequests = 0
  const denialClosed=new Set()
  const upstream = http.createServer((req, res) => {
  if(req.url==='/api/v1/admin/session-authority'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status_code:0,data:{admin_id:'1',username:'fixture'}}))}

    if (req.url.startsWith('/api/v1/admin/dashboard')) {
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status_code:0,data:{today_orders:1,fixture:'x'.repeat(2048)}}));return
    }
    if (req.url.includes('/(id)/10')) {
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,conversation:{id:10,context:{fixture:'x'.repeat(2048)}},items:[]}));return
    }
    if (req.url.startsWith('/api/v1/admin/orders')) {
      orderRequests++
      res.writeHead(200,{'content-type':'application/json'})
      res.end(JSON.stringify({status_code:0,data:[{id:101,user_id:7,order_no:'KS-101'},{id:202,user_id:8,order_no:'KS-202'},{id:303,user_id:0,user:{id:7},order_no:'KS-303'}].map(order=>({...order,items:[{title:'fixture'}],total_amount:'1.00',status:'paid'}))}))
      return
    }
    if (req.url.startsWith('/api/v1/admin/products/')) {
      const id = req.url.split('/').at(-1)
      res.writeHead(id === '106' ? 403 : 200, {'content-type':'application/json'})
      res.end({
        101: '<not-json>', 102: '{"ok":false}', 103: '{"status_code":null}',
        104: '{"status_code":0,"data":{"id":104}}',
        105: '{"status_code":403,"msg":"private upstream fixture"}',
        106: '<forbidden>', 107: '{"status_code":"garbage"}',
        108: '{"status_code":0.5}', 109: 'null',
        110: '{"status_code":0}', 111: '{"status_code":0,"data":null}',
      }[id] || '{}')
      return
    }
    const stuckStatus=({'13':403,'14':404,'15':401})[req.url.split('/').at(-1)]
    if(stuckStatus){
      res.on('close',()=>{if(!res.writableEnded)denialClosed.add(req.url)})
      res.writeHead(stuckStatus,{'content-type':'application/json'})
      res.write('{"ok":false,')
      return
    }
    res.writeHead(req.url.endsWith('/4') ? 403 : 200, {'content-type':'application/json'})
    if (req.url.endsWith('/1')) {
      res.write('{"conversation":')
    } else if (req.url.endsWith('/2')) {
      res.end('<not-json>')
    } else if (req.url.endsWith('/4')) {
      res.end('{"ok":false,"message":"private fixture upstream detail"}')
    } else if (req.url.endsWith('/5')) {
      res.end('{"ok":false,"message":"fixture logical error"}')
    } else if (req.url.endsWith('/6')) {
      res.end('{"ok":true}')
    } else if (req.url.endsWith('/7')) {
      res.end('{"ok":true,"conversation":{"id":7,"context":{"koshop_user_id":"7","koshop_identity_verified":0,"koshop_guest_order_ids":["101"]}}}')
    } else if (req.url.endsWith('/8')) {
      res.end('{"ok":true,"conversation":{"id":8,"context":{"koshop_user_id":"7","koshop_identity_verified":1}}}')
    } else if (req.url.endsWith('/9')) {
      res.end('{"ok":true,"conversation":{"id":9,"context":{"koshop_user_id":"","koshop_guest_order_ids":["KS-202"]}}}')
    } else if (req.url.endsWith('/12')) {
      res.end('{"ok":true,"conversation":{"id":999,"context":{"koshop_user_id":"7","koshop_identity_verified":1}}}')
    } else {
      res.end(JSON.stringify({ok:true,conversation:{id:3,buyerId:'synthetic-private-buyer-id',buyerName:'Fixture',untrusted:'secret-fixture',context:{koshop_user_id:'7',koshop_identity_verified:1,koshop_browser_id:'private-browser-marker',koshop_guest_order_ids:['private-proof'],unknown:'secret-fixture'}}}))
    }
  })
  const port = await listen(upstream)
  let bffPort
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/server.mjs', import.meta.url))], {
    env: {
      HOST:'127.0.0.1', PORT:'0',
      DUJIAO_API_BASE:'http://127.0.0.1:'+port,
      LHC_API_BASE:'http://127.0.0.1:'+port, LHC_REQUEST_TIMEOUT_MS:'1000',
      SELLER_SESSION_FILE:sessionFile, SELLER_UPSTREAM_RESPONSE_MAX_BYTES:'1024',
      KOSHOP_SELLER_OPERATOR_MAP:'{"fixture":1}',
      QUICK_REPLIES_FILE:path.join(dir, 'replies.json'),
      DUJIAO_ADMIN_TOKEN:'fixture-only', NO_PROXY:'127.0.0.1'
    },
    stdio: ['ignore','pipe','pipe']
  })
  const closed = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  let startup
  try {
    await Promise.race([
      new Promise(resolve => {
        let stdout = ''
        child.stdout.setEncoding('utf8').on('data', chunk => {
          stdout += chunk
          const bound=stdout.match(/Koshop seller BFF listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/);if(bound&&Number(bound[1])>0&&Number(bound[1])<=65535){bffPort=Number(bound[1]);resolve()}
        })
      }),
      once(child, 'exit').then(() => { throw new Error('Fixture BFF exited: '+stderr) }),
      new Promise((_, reject) => { startup = setTimeout(() => reject(new Error('Fixture BFF start timed out')), 5000) })
    ])
    const url = id => 'http://127.0.0.1:'+bffPort+'/api/koshop-seller/messages/conversations/'+id+'/context'
    const get = id => fetch(url(id), {
      headers: { cookie: 'koshop_seller_session='+sessionId },
      signal: AbortSignal.timeout(5000),
    })
    const denied = await fetch(url(3), { signal: AbortSignal.timeout(5000) })
    assert.equal(denied.status, 401, 'DUJIAO_ADMIN_TOKEN must never bypass seller-session authentication')
    // Send invalid JSON shapes to the actual BFF, not the upstream login.
    const login = raw => fetch('http://127.0.0.1:'+bffPort+'/api/koshop-seller/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: raw, signal: AbortSignal.timeout(5000),
    })
    for (const raw of ['null', '[]', 'true', '"text"']) {
      const invalid = await login(raw)
      assert.equal(invalid.status, 400, raw)
      assert.equal((await invalid.json()).ok, false)
    }
    for (const raw of ['{"username":42,"password":"fixture"}', '{"username":"fixture","password":42}', '{}']) {
      const invalid = await login(raw)
      assert.equal(invalid.status, 422, raw)
      assert.equal((await invalid.json()).ok, false)
    }
    // Test product mutation through BFF against a fake upstream. A malformed
    // HTTP 200 must never report a successful state change to the seller.
    for (const [id, expected] of [[101,502],[102,502],[103,502],[104,200],[105,403],[106,403],[107,502],[108,502],[109,502],[110,502],[111,200]]) {
      const result = await fetch('http://127.0.0.1:'+bffPort+'/api/koshop-seller/products/'+id+'/status', {
        method:'POST', headers:{'content-type':'application/json',cookie:'koshop_seller_session='+sessionId},
        body:'{"status":"on_sale"}', signal:AbortSignal.timeout(5000),
      })
      assert.equal(result.status, expected, 'product status fixture '+id)
      assert.equal((await result.json()).ok, expected === 200)
    }
    for(const [id,status] of [[13,403],[14,404],[15,401]]){
      for(const route of [url(id),'http://127.0.0.1:'+bffPort+'/api/koshop-seller/messages/conversations/'+id+'/messages']){
        const deniedRead=await fetch(route,{headers:{cookie:'koshop_seller_session='+sessionId},signal:AbortSignal.timeout(5000)})
        assert.equal(deniedRead.status,status,'Definitive upstream denial must survive a stalled body: '+route)
        const data=await deniedRead.json()
        assert.equal(data.ok,false)
        assert.equal(data.context,undefined);assert.equal(data.items,undefined)
      }
    }
    const closeDeadline=performance.now()+2000
    while(denialClosed.size<6&&performance.now()<closeDeadline)await new Promise(resolve=>setTimeout(resolve,10))
    assert.equal(denialClosed.size,6,'Discarded denial streams must close without waiting for body completion')
    const malformed = await get(2)
    assert.equal(malformed.status, 502)
    assert.equal((await malformed.json()).ok, false)
    const forbidden = await get(4)
    assert.equal(forbidden.status, 403)
    assert.equal((await forbidden.json()).message, '无权执行此操作')
    const logicalError = await get(5)
    assert.equal(logicalError.status, 502)
    const missingContext = await get(6)
    assert.equal(missingContext.status, 502)
    const good = await get(3)
    assert.equal(good.status, 200)
    const visible=(await good.json()).context
    assert.equal(visible.koshop_user_id, '7')
    assert.equal(visible.koshop_guest_order_ids,undefined)
    assert.equal(visible.koshop_browser_id,undefined)
    assert.equal(visible.unknown,undefined)
    const detail=await fetch('http://127.0.0.1:'+bffPort+'/api/koshop-seller/messages/conversations/3',{headers:{cookie:'koshop_seller_session='+sessionId}})
    assert.equal(detail.status,200)
    const safe=await detail.json()
    assert.equal(safe.conversation.buyerId,'chat:3')
    assert.equal(safe.conversation.buyerName,'Fixture')
    assert.ok(!JSON.stringify(safe).includes('synthetic-private-buyer-id'))
    assert.ok(!JSON.stringify(safe).includes('secret-fixture'))
    const wrongDetail=await fetch('http://127.0.0.1:'+bffPort+'/api/koshop-seller/messages/conversations/12',{headers:{cookie:'koshop_seller_session='+sessionId}})
    assert.equal(wrongDetail.status,502)
    assert.equal((await wrongDetail.json()).conversation,undefined)
    const wrong=await get(12)
    assert.equal(wrong.status,502)
    assert.equal((await wrong.json()).context,undefined)
    const listOrders = id => fetch('http://127.0.0.1:'+bffPort+'/api/koshop-seller/messages/conversations/'+id+'/orders',{
      headers:{cookie:'koshop_seller_session='+sessionId},signal:AbortSignal.timeout(5000),
    })
    const wrongOrder=await listOrders(12)
    assert.equal(wrongOrder.status,502)
    assert.equal(orderRequests,0,'Wrong conversation cannot query orders')
    const unverified = await listOrders(7)
    assert.equal(unverified.status,403)
    assert.equal(orderRequests,0,'unverified buyer must not query upstream orders')
    const registered = await listOrders(8)
    assert.equal(registered.status,200)
    assert.deepEqual((await registered.json()).items.map(item=>String(item.id)),['101'])
    const guest = await listOrders(9)
    assert.equal(guest.status,200)
    assert.deepEqual((await guest.json()).items.map(item=>String(item.id)),['202'])
    assert.equal(orderRequests,2)
    for (const route of [url(10),'http://127.0.0.1:'+bffPort+'/api/koshop-seller/messages/conversations/10/messages','http://127.0.0.1:'+bffPort+'/api/koshop-seller/dashboard']) {
      const oversized=await fetch(route,{headers:{cookie:'koshop_seller_session='+sessionId},signal:AbortSignal.timeout(5000)})
      assert.equal(oversized.status,502,route)
      assert.match((await oversized.json()).message,/上游服务响应过大/)
    }
    const stalled = await get(1)
    assert.equal(stalled.status, 504)
    assert.equal((await stalled.json()).message, '上游客服服务响应超时')
  } finally {
    clearTimeout(startup)
    child.kill()
    await closed
    upstream.closeAllConnections()
    await new Promise(resolve => upstream.close(resolve))
    await rm(dir, { recursive:true, force:true })
  }
})
