// Provider QR content may be opaque (including native payment app schemes),
// but browser navigation is a different capability. Automatic navigation
// is limited to credential-free HTTP(S); known payment-app deep links may
// only be launched by an explicit user click.
const nativePaymentSchemes = new Set(['weixin:', 'alipay:', 'alipays:'])

export function safePaymentNavigationURL(value, automatic = false) {
  if (typeof value !== 'string' || /[\\\u0000-\u001f\u007f]/.test(value)) return ''
  const target = value.trim()
  if (!target || !/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return ''
  try {
    const url = new URL(target)
    if (!url.hostname || url.username || url.password) return ''
    if (url.protocol === 'https:' || url.protocol === 'http:') return target
    if (!automatic && nativePaymentSchemes.has(url.protocol)) return target
  } catch { /* malformed navigation target */ }
  return ''
}
