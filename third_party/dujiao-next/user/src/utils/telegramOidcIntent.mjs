import { safeAuthRedirect, safeAuthorizationUrl } from './authNavigation.mjs'

// The API generates a 32-byte base64url state and retains it for 600 seconds.
// Match the same-browser start as well as the server's own PKCE/state checks.
const KEY = 'tg_oidc_v2_intent'
const TTL = 600_000
const validState = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const validAccount = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)
  && (value.length < 20 || value <= '18446744073709551615')

export function rememberTelegramOidcIntent(storage, rawUrl, kind, account, redirect, now = Date.now()) {
  const url = safeAuthorizationUrl(rawUrl)
  if (!url || (kind !== 'login' && kind !== 'bind') || !Number.isFinite(now)) return ''
  const parsed = new URL(url)
  // Matches the production backend endpoint and rejects ambiguous state params.
  if (parsed.origin !== 'https://oauth.telegram.org' || parsed.pathname !== '/auth' || parsed.searchParams.getAll('state').length !== 1) return ''
  const state = parsed.searchParams.get('state')
  if (!validState(state) || (kind === 'bind' && !validAccount(account))) return ''
  const record = { kind, state, account: kind === 'bind' ? account : '', redirect: safeAuthRedirect(redirect, ''), startedAt: now }
  try {
    storage.setItem(KEY, JSON.stringify(record))
    // Do not allow legacy intent-only records to stand in for a matching state.
    storage.removeItem('tg_oidc_intent')
    storage.removeItem('tg_oidc_redirect')
    return url
  } catch { return '' }
}

export function consumeTelegramOidcIntent(storage, state, account, now = Date.now()) {
  if (!validState(state) || !Number.isFinite(now)) return null
  try {
    const raw = storage.getItem(KEY)
    const pending = raw ? JSON.parse(raw) : null
    if (!pending || pending.state !== state) return null
    // Consume only the matching browser record, never a different pending flow.
    storage.removeItem(KEY)
    if (!Number.isFinite(pending.startedAt) || now < pending.startedAt || now - pending.startedAt >= TTL) return null
    if (pending.kind === 'login' && !account && pending.account === '') return { kind: 'login', redirect: safeAuthRedirect(pending.redirect, '') }
    if (pending.kind === 'bind' && validAccount(account) && account === pending.account) return { kind: 'bind', redirect: '' }
    return null
  } catch { return null }
}
