import { createHash } from 'node:crypto'
import { isIP } from 'node:net'


export function resolveLoginClientIp(headers = {}, remoteAddress = '') {
  for (const name of ['x-real-ip', 'cf-connecting-ip']) {
    const raw = headers[name]
    const candidate = Array.isArray(raw) ? raw[0] : raw
    const value = String(candidate || '').split(',')[0].trim()
    if (isIP(value)) return value
  }
  const remote = String(remoteAddress || '').trim()
  return isIP(remote) ? remote : 'unknown'
}

const digest = value => createHash('sha256').update(String(value)).digest('hex')

export function createLoginRateLimiter({
  store,
  maxAttempts = 8,
  windowSeconds = 900,
  blockSeconds = 900,
  maxEntries = 20000,
  now = () => Date.now(),
}) {
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function') {
    throw new TypeError('login rate-limit store is required')
  }

  let entries = {}
  let loaded = false

  const accountKey = username => `account:${digest(String(username || '').trim().toLowerCase())}`
  const ipKey = ip => `ip:${digest(String(ip || '').trim())}`

  function prune(nowSeconds) {
    for (const [key, entry] of Object.entries(entries)) {
      if (!entry || !Number.isFinite(Number(entry.windowEndsAt)) || (Number(entry.windowEndsAt) <= nowSeconds && Number(entry.blockedUntil || 0) <= nowSeconds)) {
        delete entries[key]
      }
    }
    const keys = Object.keys(entries)
    if (keys.length > maxEntries) {
      keys.sort((a, b) => Math.max(Number(entries[a]?.windowEndsAt || 0), Number(entries[a]?.blockedUntil || 0)) - Math.max(Number(entries[b]?.windowEndsAt || 0), Number(entries[b]?.blockedUntil || 0)))
      for (const key of keys.slice(0, keys.length - maxEntries)) delete entries[key]
    }
  }

  async function load() {
    const value = await store.read({})
    entries = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    prune(Math.floor(now() / 1000))
    await store.write(entries)
    loaded = true
  }

  async function ensureLoaded() {
    if (!loaded) await load()
  }

  async function consume(ip, username) {
    await ensureLoaded()
    const nowSeconds = Math.floor(now() / 1000)
    prune(nowSeconds)
    const keys = [ipKey(ip), accountKey(username)]
    let retryAfter = 0

    for (const key of keys) {
      const entry = entries[key]
      if (entry && Number(entry.blockedUntil) > nowSeconds) {
        retryAfter = Math.max(retryAfter, Number(entry.blockedUntil) - nowSeconds)
      }
    }
    if (retryAfter > 0) return { allowed: false, retryAfter }

    let blocked = false
    for (const key of keys) {
      let entry = entries[key]
      if (!entry || Number(entry.windowEndsAt) <= nowSeconds) {
        entry = { count: 0, windowEndsAt: nowSeconds + windowSeconds, blockedUntil: 0 }
      }
      entry.count = Number(entry.count || 0) + 1
      if (entry.count > maxAttempts) {
        entry.blockedUntil = nowSeconds + blockSeconds
        retryAfter = Math.max(retryAfter, blockSeconds)
        blocked = true
      }
      entries[key] = entry
    }

    await store.write(entries)
    return blocked ? { allowed: false, retryAfter: Math.max(1, retryAfter) } : { allowed: true, retryAfter: 0 }
  }

  async function clearAccount(username) {
    await ensureLoaded()
    delete entries[accountKey(username)]
    await store.write(entries)
  }

  return { load, consume, clearAccount }
}
