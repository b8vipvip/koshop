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
      username: 'fixture', dujiaoToken: 'fixture-only',
      createdAt: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    },
  }))
  const upstream = http.createServer((req, res) => {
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
    } else {
      res.end('{"conversation":{"context":{"koshop_user_id":"fixture"}}}')
    }
  })
  const port = await listen(upstream)
  const reserve = http.createServer()
  const bffPort = await listen(reserve)
  reserve.close()
  await once(reserve, 'close')
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/server.mjs', import.meta.url))], {
    env: {
      HOST:'127.0.0.1', PORT:String(bffPort),
      LHC_API_BASE:'http://127.0.0.1:'+port, LHC_REQUEST_TIMEOUT_MS:'1000',
      SELLER_SESSION_FILE:sessionFile,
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
          if (stdout.includes('Koshop seller BFF listening')) resolve()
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
    assert.equal((await good.json()).context.koshop_user_id, 'fixture')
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
