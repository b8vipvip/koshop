import type { RouteLocationNormalizedLoaded, RouteLocationNormalized } from 'vue-router'
import { affiliateAPI } from '../api'
import { useAppStore } from '../stores/app'

const AFFILIATE_STORAGE_KEY = 'dj_affiliate_attribution'
const AFFILIATE_VISITOR_KEY = 'dj_affiliate_visitor_key'
const AFFILIATE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const VISITOR_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const AFFILIATE_CLOCK_TOLERANCE_MS = 5 * 60 * 1000
let attributionSuppressed = false

type AffiliateAttribution = {
    code: string
    expires_at: number
}

const normalizeAffiliateCode = (raw: string) => {
    const value = String(raw || '').trim().toUpperCase()
    return /^[A-Z0-9]{4,32}$/.test(value) ? value : ''
}

const safeGet = (key: string): string | null => {
    if (typeof window === 'undefined') return null
    try { return localStorage.getItem(key) } catch { return null }
}

const safeSet = (key: string, value: string): boolean => {
    if (typeof window === 'undefined') return false
    try {
        localStorage.setItem(key, value)
        return localStorage.getItem(key) === value
    } catch { return false }
}

const safeRemove = (key: string): boolean => {
    if (typeof window === 'undefined') return false
    try { localStorage.removeItem(key); return localStorage.getItem(key) === null } catch { return false }
}

export const clearAffiliateCode = () => {
    attributionSuppressed = true
    safeRemove(AFFILIATE_STORAGE_KEY)
    safeRemove(AFFILIATE_VISITOR_KEY)
}

const serverTime = (): number | null => {
    try {
        const now = useAppStore().getServerTime()
        return Number.isFinite(now) ? now : null
    } catch { return null }
}

const readAttribution = (): AffiliateAttribution | null => {
    if (attributionSuppressed) return null
    const raw = safeGet(AFFILIATE_STORAGE_KEY)
    if (!raw) return null
    const now = serverTime()
    if (now === null) return null
    try {
        const parsed = JSON.parse(raw) as Partial<AffiliateAttribution>
        const code = normalizeAffiliateCode(String(parsed.code || ''))
        const expiresAt = Number(parsed.expires_at || 0)
        if (!code || !Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + AFFILIATE_TTL_MS + AFFILIATE_CLOCK_TOLERANCE_MS) {
            clearAffiliateCode()
            return null
        }
        return { code, expires_at: expiresAt }
    } catch {
        clearAffiliateCode()
        return null
    }
}

const writeAttribution = (code: string): boolean => {
    const now = serverTime()
    if (now === null || !Number.isFinite(now + AFFILIATE_TTL_MS)) { attributionSuppressed = true; return false }
    const persisted = safeSet(AFFILIATE_STORAGE_KEY, JSON.stringify({ code, expires_at: now + AFFILIATE_TTL_MS }))
    // If a new chosen referral cannot replace an older stored one, do not
    // silently fall back to that older promoter for the current page.
    attributionSuppressed = !persisted
    return persisted
}

const readVisitorKey = (): string => {
    const existing = String(safeGet(AFFILIATE_VISITOR_KEY) || '').trim()
    return VISITOR_KEY_PATTERN.test(existing) ? existing : ''
}

// Stable, high-entropy ID only for a referral. Do not generate a tracking
// identity for unrelated checkout or publish one that storage did not retain.
const ensureVisitorKey = (): string => {
    const existing = readVisitorKey()
    if (existing) return existing
    try {
        if (typeof crypto === 'undefined') return ''
        let next = ''
        if (typeof crypto.randomUUID === 'function') next = crypto.randomUUID()
        else if (typeof crypto.getRandomValues === 'function') {
            next = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')
        }
        if (!VISITOR_KEY_PATTERN.test(next)) return ''
        return safeSet(AFFILIATE_VISITOR_KEY, next) ? next : ''
    } catch { return '' }
}

const resolveQueryCode = (route: RouteLocationNormalizedLoaded | RouteLocationNormalized) => {
    const raw = Array.isArray(route.query.aff) ? route.query.aff[0] : route.query.aff
    return raw ? normalizeAffiliateCode(String(raw)) : ''
}

// Analytics require the route kind, not query/hash or private dynamic IDs.
const landingRouteKind = (route: RouteLocationNormalizedLoaded | RouteLocationNormalized): string => {
    const matched = route.matched || []
    const path = matched[matched.length - 1]?.path || '/'
    if (!path.startsWith('/') || path.startsWith('//')) return '/'
    return Array.from(path.split(/[?#]/, 1)[0] || '/').slice(0, 512).join('') || '/'
}

const safeReferrerOrigin = (): string => {
    if (typeof document === 'undefined') return ''
    try {
        const url = new URL(document.referrer)
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : ''
    } catch { return '' }
}

export const getAffiliateCode = () => readAttribution()?.code || ''

export const getAffiliateVisitorKey = () => readAttribution() ? readVisitorKey() : ''

// A different browser tab can replace either storage record between reads.
// Checkout never combines a stale code with a replacement visitor identity.
export const getAffiliateAttributionSnapshot = () => {
    const empty = { code: '', visitorKey: '' }
    const first = readAttribution()
    if (!first) return empty
    const visitorKey = readVisitorKey()
    const second = readAttribution()
    if (!second || first.code !== second.code || first.expires_at !== second.expires_at || visitorKey !== readVisitorKey()) return empty
    return { code: first.code, visitorKey }
}

export const captureAffiliateFromRoute = async (route: RouteLocationNormalizedLoaded | RouteLocationNormalized) => {
    try {
        const code = resolveQueryCode(route)
        if (!code || typeof window === 'undefined') return
        if (serverTime() === null) { attributionSuppressed = true; return }
        const previous = readAttribution()
        if (!previous && !safeRemove(AFFILIATE_VISITOR_KEY)) { attributionSuppressed = true; return }
        if (!writeAttribution(code)) return
        const visitorKey = ensureVisitorKey()
        if (!visitorKey) return
        const current = getAffiliateAttributionSnapshot()
        if (current.code !== code || current.visitorKey !== visitorKey) return
        await affiliateAPI.trackClick({
            affiliate_code: code,
            visitor_key: visitorKey,
            landing_path: landingRouteKind(route),
            referrer: safeReferrerOrigin(),
        })
    } catch {
        // Attribution is best-effort; its storage/network must never break
        // navigation, checkout, order submission, or payment.
    }
}
