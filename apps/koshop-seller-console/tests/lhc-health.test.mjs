import assert from 'node:assert/strict'
import test from 'node:test'
import { checkLhcApiToken } from '../server/lhc-health.mjs'

test('reports missing LHC base URL or token without exposing either value', async () => {
  assert.deepEqual(await checkLhcApiToken(async () => { throw new Error('must not fetch') }, '', 'secret'), {
    configured: false, tokenConfigured: true, reachable: false, authenticated: false, status: 503,
  })
  assert.deepEqual(await checkLhcApiToken(async () => { throw new Error('must not fetch') }, 'https://lhc.example', ''), {
    configured: true, tokenConfigured: false, reachable: false, authenticated: false, status: 503,
  })
})

test('confirms the BFF token is accepted by the PHP LHC endpoint', async () => {
  let requestedUrl = ''
  let requestedAuthorization = ''
  const result = await checkLhcApiToken(async (url, options) => {
    requestedUrl = String(url)
    requestedAuthorization = options.headers.authorization
    return { ok: true, status: 200, json: async () => ({ ok: true, service: 'koshopchat-api' }) }
  }, 'https://lhc.example', 'private-token')
  assert.deepEqual(result, { configured: true, tokenConfigured: true, reachable: true, authenticated: true, status: 200 })
  assert.ok(requestedUrl.endsWith('/index.php/site_admin/koshopchat/api/(action)/health'))
  assert.equal(requestedAuthorization, 'Bearer private-token')
})

test('distinguishes a reachable PHP endpoint with a rejected token', async () => {
  const result = await checkLhcApiToken(async () => ({
    ok: false, status: 401, json: async () => ({ ok: false }),
  }), 'https://lhc.example', 'wrong-token')
  assert.deepEqual(result, { configured: true, tokenConfigured: true, reachable: true, authenticated: false, status: 401 })
})

test('reports upstream timeouts as unreachable without leaking credentials', async () => {
  const stalledFetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
  })
  const result = await checkLhcApiToken(stalledFetch, 'https://lhc.example', 'private-token', 1000)
  assert.deepEqual(result, { configured: true, tokenConfigured: true, reachable: false, authenticated: false, status: 504 })
})

test('reports a response-body timeout as unreachable rather than a token rejection', async () => {
  const result = await checkLhcApiToken(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      const error = new Error('body stalled after headers')
      error.name = 'TimeoutError'
      throw error
    },
  }), 'https://lhc.example', 'private-token')
  assert.deepEqual(result, {
    configured: true, tokenConfigured: true, reachable: false, authenticated: false, status: 504,
  })
})
