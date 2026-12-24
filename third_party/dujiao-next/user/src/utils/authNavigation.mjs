// Only same-origin application paths may be used as post-authentication destinations.
// Reject ambiguous browser interpretations without decoding query values.
export function safeAuthRedirect(value, fallback = '/me/orders') {
  if (typeof value !== 'string' || !value.startsWith('/') || /^\/(?:\/|%2f|%5c)/i.test(value)
    || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback
  return value
}

// The authorization URL is produced by the server. Still fail closed on
// non-HTTPS or credential-bearing URLs before performing browser navigation.
export function safeAuthorizationUrl(value) {
  if (typeof value !== 'string' || /[\\\u0000-\u001f\u007f]/.test(value)) return ''
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : ''
  } catch { return '' }
}
