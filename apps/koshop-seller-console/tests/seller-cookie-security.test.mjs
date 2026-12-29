import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
const start = source.indexOf('const secure=req=>')
const end = source.indexOf('const tokenFrom=', start)
assert.ok(start >= 0 && end > start, 'seller cookie security helpers must remain discoverable')
const { secure, setCookie } = new Function(
  'cookieName',
  'sessionTtl',
  source.slice(start, end) + '; return { secure, setCookie }',
)('koshop_seller_session', 3600)

const request = (headers = {}, encrypted = false) => ({
  headers,
  socket: { encrypted },
})

test('seller session cookie is Secure behind the public HTTPS proxy', () => {
  const cookie = setCookie(request({ 'x-forwarded-proto': 'https' }), 'session-id')
  assert.equal(secure(request({ 'x-forwarded-proto': 'https' })), true)
  assert.match(cookie, /; HttpOnly;/)
  assert.match(cookie, /; SameSite=Lax;/)
  assert.match(cookie, /; Path=\//)
  assert.match(cookie, /; Max-Age=3600/)
  assert.match(cookie, /; Secure$/)
})

test('seller session cookie remains local-development compatible without HTTPS', () => {
  const plainRequest = request({ 'x-forwarded-proto': 'http' })
  const cookie = setCookie(plainRequest, 'session-id')
  assert.equal(secure(plainRequest), false)
  assert.doesNotMatch(cookie, /; Secure(?:;|$)/)
  assert.match(cookie, /; HttpOnly;/)
  assert.match(cookie, /; SameSite=Lax;/)
})

test('an encrypted origin socket also produces a Secure seller session cookie', () => {
  const encryptedRequest = request({}, true)
  assert.equal(secure(encryptedRequest), true)
  assert.match(setCookie(encryptedRequest, 'session-id'), /; Secure$/)
})
