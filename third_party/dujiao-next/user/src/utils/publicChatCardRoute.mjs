// Navigation uses the storefront's actual named routes, not arbitrary stored URLs.
function safeSegment(value) {
  if (typeof value !== 'string' || !value || value.length > 200 || value !== value.trim() ||
      value === '.' || value === '..' || /[\\/\u0000-\u001f\u007f]/.test(value)) return null
  return value
}
export function publicChatOrderRoute(card, authenticated) {
  const orderNo = safeSegment(card?.orderNo)
  if (!orderNo) return null
  return {name: authenticated ? 'order-detail' : 'guest-order-detail', params: {order_no: orderNo}}
}
export function publicChatProductRoute(value, storefrontOrigin) {
  if (typeof value !== 'string' || !value || value.length > 2048 ||
      /[\\\u0000-\u0020\u007f]/.test(value) || value.startsWith('//')) return null
  try {
    const origin = new URL(storefrontOrigin).origin
    const url = new URL(value, origin)
    if (url.username || url.password || !['http:','https:'].includes(url.protocol)) return null
    if (url.origin !== origin && !['https://shop.cn12.vip','https://www.shop.cn12.vip'].includes(url.origin)) return null
    const match = /^\/products\/([^/]+)\/?$/.exec(url.pathname)
    const slug = match && safeSegment(decodeURIComponent(match[1]))
    return slug ? {name:'product-detail',params:{slug}} : null
  } catch { return null }
}
