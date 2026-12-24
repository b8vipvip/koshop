import { createHash } from 'node:crypto'
import { isIP } from 'node:net'


function canonicalLoginIp(value) {
  if (typeof value !== 'string') return ''
  const candidate = value.trim()
  const version = isIP(candidate)
  if (version === 4) return candidate
  if (version !== 6 || candidate.includes('%')) return ''
  try {
    const address = new URL(`http://[${candidate}]/`).hostname.slice(1, -1)
    // Node may present an IPv4 TCP peer as an IPv4-mapped IPv6 address.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address)
    if (mapped) {
      const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16)
      return [high >> 8, high & 255, low >> 8, low & 255].join('.')
    }
    return address
  } catch { return '' }
}

export function resolveLoginClientIp(headers = {}, remoteAddress = '', trustedProxyIps = '') {
  const remote = canonicalLoginIp(remoteAddress)
  // The default installation listens on loopback behind a local proxy.
  // Forwarded headers from direct non-proxy peers are never authoritative.
  const configured = Array.isArray(trustedProxyIps) ? trustedProxyIps : String(trustedProxyIps || '').split(',')
  const trusted = remote === '::1' || remote.startsWith('127.') || (remote && configured.some(value => canonicalLoginIp(value) === remote))
  if (trusted) {
    for (const name of ['x-real-ip', 'cf-connecting-ip']) {
      const raw = headers[name]
      const candidate = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : '') : raw
      const value = canonicalLoginIp(candidate)
      if (value) return value
    }
  }
  return remote || 'unknown'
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
  let loading = null

  const accountKey = username => `account:${digest(String(username || '').trim().toLowerCase())}`
  const ipKey = ip => `ip:${digest(canonicalLoginIp(ip) || 'unknown')}`

  function prune(nowSeconds) {
    for (const [key, entry] of Object.entries(entries)) {
      if (!entry || !Number.isFinite(Number(entry.windowEndsAt)) || (Number(entry.windowEndsAt) <= nowSeconds && Number(entry.blockedUntil || 0) <= nowSeconds)) {
        delete entries[key]
      }
    }
    // Never evict a live account/IP counter to admit a new one. A full
    // limiter may reject new entries until natural expiry; existing
    // counters, including active blocks, remain authoritative.
  }

  async function load() {
    if (loaded) return
    if (!loading) {
      loading = (async () => {
        const value = await store.read({})
        entries = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
        prune(Math.floor(now() / 1000))
        await store.write(entries)
        loaded = true
      })().finally(() => { loading = null })
    }
    await loading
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

    const newKeys = keys.filter(key => !Object.hasOwn(entries, key)).length
    if (newKeys && Object.keys(entries).length + newKeys > maxEntries) {
      let nextExpiry = Number.POSITIVE_INFINITY
      for (const entry of Object.values(entries)) {
        const expiry = Math.max(Number(entry.windowEndsAt || 0), Number(entry.blockedUntil || 0))
        if (expiry > nowSeconds) nextExpiry = Math.min(nextExpiry, expiry)
      }
      return { allowed: false, retryAfter: Math.max(1, Number.isFinite(nextExpiry) ? nextExpiry - nowSeconds : windowSeconds) }
    }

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
