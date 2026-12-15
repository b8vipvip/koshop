import { fetchWithTimeout } from './upstream-request.mjs'

export async function checkLhcApiToken(fetchImpl, base, token, timeoutMs = 5000) {
  const configured = Boolean(String(base || '').trim())
  const tokenConfigured = Boolean(String(token || '').trim())
  if (!configured || !tokenConfigured) {
    return { configured, tokenConfigured, reachable: false, authenticated: false, status: 503 }
  }

  try {
    const url = new URL('/index.php/site_admin/koshopchat/api/(action)/health', base)
    const response = await fetchWithTimeout(fetchImpl, url, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    }, timeoutMs)
    const data = await response.json().catch(() => null)
    const authenticated = Boolean(response.ok && data?.ok === true)
    return {
      configured: true,
      tokenConfigured: true,
      reachable: true,
      authenticated,
      status: authenticated ? 200 : response.status,
    }
  } catch (error) {
    return {
      configured: true,
      tokenConfigured: true,
      reachable: error?.status !== 504 && error?.code !== 'UPSTREAM_TIMEOUT',
      authenticated: false,
      status: Number(error?.status) || 502,
    }
  }
}
