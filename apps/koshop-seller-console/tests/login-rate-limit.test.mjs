import assert from 'node:assert/strict'
import test from 'node:test'
import { createLoginRateLimiter } from '../server/login-rate-limit.mjs'

function memoryStore(initial = {}) {
  let value = structuredClone(initial)
  return {
    async read() { return structuredClone(value) },
    async write(next) { value = structuredClone(next) },
    snapshot() { return structuredClone(value) },
  }
}

test('limits repeated attempts by both IP and account', async () => {
  const store = memoryStore()
  const limiter = createLoginRateLimiter({ store, maxAttempts: 2, windowSeconds: 60, blockSeconds: 120, now: () => 1_000_000 })
  await limiter.load()
  assert.deepEqual(await limiter.consume('203.0.113.1', 'seller'), { allowed: true, retryAfter: 0 })
  assert.deepEqual(await limiter.consume('203.0.113.1', 'seller'), { allowed: true, retryAfter: 0 })
  const blocked = await limiter.consume('203.0.113.1', 'seller')
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.retryAfter, 120)
})

test('account limit follows the account across IPs', async () => {
  const store = memoryStore()
  const limiter = createLoginRateLimiter({ store, maxAttempts: 1, windowSeconds: 60, blockSeconds: 90, now: () => 2_000_000 })
  await limiter.load()
  assert.equal((await limiter.consume('203.0.113.1', 'seller')).allowed, true)
  const blocked = await limiter.consume('203.0.113.2', 'seller')
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.retryAfter, 90)
})

test('successful login clears account counter but does not clear IP counter', async () => {
  const store = memoryStore()
  const limiter = createLoginRateLimiter({ store, maxAttempts: 1, windowSeconds: 60, blockSeconds: 90, now: () => 3_000_000 })
  await limiter.load()
  await limiter.consume('203.0.113.1', 'seller')
  await limiter.clearAccount('seller')
  assert.equal((await limiter.consume('203.0.113.2', 'seller')).allowed, true)
  assert.equal((await limiter.consume('203.0.113.1', 'other')).allowed, false)
})

test('rate limits survive process restart and expire after the window', async () => {
  const store = memoryStore()
  let current = 4_000_000
  const first = createLoginRateLimiter({ store, maxAttempts: 1, windowSeconds: 60, blockSeconds: 90, now: () => current })
  await first.load()
  await first.consume('203.0.113.1', 'seller')
  const restarted = createLoginRateLimiter({ store, maxAttempts: 1, windowSeconds: 60, blockSeconds: 90, now: () => current })
  await restarted.load()
  assert.equal((await restarted.consume('203.0.113.1', 'seller')).allowed, false)
  current += 61_000
  assert.equal((await restarted.consume('203.0.113.1', 'seller')).allowed, true)
})

test('block duration remains effective after the rate window expires', async () => {
  const store = memoryStore()
  let current = 6_000_000
  const limiter = createLoginRateLimiter({ store, maxAttempts: 1, windowSeconds: 60, blockSeconds: 120, now: () => current })
  await limiter.load()
  await limiter.consume('203.0.113.1', 'seller')
  assert.equal((await limiter.consume('203.0.113.1', 'seller')).allowed, false)
  current += 61_000
  const stillBlocked = await limiter.consume('203.0.113.1', 'seller')
  assert.equal(stillBlocked.allowed, false)
  assert.equal(stillBlocked.retryAfter, 59)
  current += 60_000
  assert.equal((await limiter.consume('203.0.113.1', 'seller')).allowed, true)
})

test('stored rate-limit keys do not expose usernames or IPs', async () => {
  const store = memoryStore()
  const limiter = createLoginRateLimiter({ store, maxAttempts: 1, now: () => 5_000_000 })
  await limiter.load()
  await limiter.consume('203.0.113.9', 'private-seller@example.com')
  const keys = Object.keys(store.snapshot()).join('|')
  assert.equal(keys.includes('203.0.113.9'), false)
  assert.equal(keys.includes('private-seller@example.com'), false)
})

test('uses the original Cloudflare visitor IP behind the local tunnel', async () => {
  const { resolveLoginClientIp } = await import('../server/login-rate-limit.mjs')
  assert.equal(resolveLoginClientIp({ 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '198.51.100.7' }, '127.0.0.1'), '198.51.100.7')
  assert.equal(resolveLoginClientIp({ 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '203.0.113.4' }, '127.0.0.1'), '203.0.113.4')
  assert.equal(resolveLoginClientIp({ 'x-real-ip': '203.0.113.4' }, '127.0.0.1'), '203.0.113.4')
  assert.equal(resolveLoginClientIp({}, '127.0.0.1'), '127.0.0.1')
  assert.equal(resolveLoginClientIp({ 'cf-connecting-ip': 'not-an-ip' }, '127.0.0.1'), '127.0.0.1')
})
