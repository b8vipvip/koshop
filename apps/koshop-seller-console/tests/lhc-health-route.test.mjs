import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('deep health check is authenticated and does not disclose configured URLs or tokens', () => {
  const server = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  const phpApi = readFileSync(new URL('../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php', import.meta.url), 'utf8')
  assert.ok(server.includes("u.searchParams.get('deep')!=='1'"))
  assert.ok(server.includes("req.headers['x-koshop-health-token']"))
  assert.ok(server.includes("timingSafeEqual(supplied,expected)"))
  assert.ok(server.includes("await fs.writeFile(probe,'ok'"))
  assert.ok(server.includes("new URL('/health',base)"))
  assert.ok(server.includes("checkLhcApiToken(fetch,lhc.base,lhc.token,5000,upstreamResponseMaxBytes)"))
  assert.ok(server.includes("dujiaoCheck.reachable"))
  assert.ok(server.includes("stateWritable"))
  assert.ok(server.includes("healthToken=String(env.SELLER_BFF_HEALTH_TOKEN||'')"))
  assert.equal(server.includes("dujiao:{base"), false)
  const authIndex = phpApi.indexOf('$authError = koshopChatApiAuthError')
  const healthIndex = phpApi.indexOf("if ($action === 'health')")
  assert.ok(authIndex >= 0 && healthIndex > authIndex)
  assert.ok(phpApi.includes("'service' => 'koshopchat-api'"))
})
