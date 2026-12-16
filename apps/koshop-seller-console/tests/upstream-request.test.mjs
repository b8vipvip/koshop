import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchWithTimeout, readJsonWithTimeout } from '../server/upstream-request.mjs'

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
