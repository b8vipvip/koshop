// Accept IDs without coercing arrays, booleans or unsafe JavaScript numbers.
function exactId(value) {
  return typeof value === 'string' ? value : Number.isSafeInteger(value) ? String(value) : ''
}

export function verifiedOrderScope(context) {
  const raw = context?.koshop_user_id
  const guestOrderIds = (Array.isArray(context?.koshop_guest_order_ids) ? context.koshop_guest_order_ids : [])
    .map(exactId).filter(id => id.length > 0)
  if (raw === undefined || raw === null || raw === '') {
    return { allowed: true, userId: '', guestOrderIds }
  }
  const userId = exactId(raw)
  const verified = context?.koshop_identity_verified
  if (!/^[1-9][0-9]*$/.test(userId) || (verified !== 1 && verified !== '1')) {
    return { allowed: false, userId: '', guestOrderIds: [] }
  }
  return { allowed: true, userId, guestOrderIds: [] }
}

// Compare canonical authorization scopes after an external asynchronous lookup.
export function sameVerifiedOrderScope(before, after) {
  if (!before?.allowed || !after?.allowed || before.userId !== after.userId) return false
  if (before.userId) return true
  const previous = new Set(before.guestOrderIds)
  const current = new Set(after.guestOrderIds)
  return previous.size === current.size && [...previous].every(id => current.has(id))
}

export function filterOwnedOrders(orders, verifiedUserId, guestOrderIds = []) {
  const userId = exactId(verifiedUserId).trim()
  const guestIds = new Set((Array.isArray(guestOrderIds) ? guestOrderIds : []).map(exactId).filter(Boolean))
  return (Array.isArray(orders) ? orders : []).filter(order => {
    if (!order || typeof order !== 'object' || !exactId(order.id)) return false
    if (userId) {
      // An explicitly present owner cannot be overridden by a nested fallback.
      const nested = order.user
      const owner = Object.hasOwn(order, 'user_id') ? order.user_id
        : nested && typeof nested === 'object' && Object.hasOwn(nested, 'id') ? nested.id : order.buyer_id
      const ownerId = exactId(owner)
      return ownerId === userId
    }
    return guestIds.has(exactId(order.id)) || guestIds.has(exactId(order.order_no))
  })
}

export function findOwnedOrder(orders, requestedId, verifiedUserId, guestOrderIds = []) {
  const id = exactId(requestedId).trim()
  if (!id || id.length > 80) return null
  return filterOwnedOrders(orders, verifiedUserId, guestOrderIds)
    .find(order => exactId(order.id) === id) || null
}

export function buildVerifiedOrderCard(payload, order) {
  const requestedId = String(payload?.orderId ?? '').trim()
  if (!order || !requestedId || String(order.id ?? '') !== requestedId) return null
  const orderNo = String(order.orderNo ?? '').trim()
  const productTitle = String(order.productTitle ?? '').trim()
  const amount = String(order.amount ?? '').trim()
  const statusText = String(order.statusText ?? '').trim()
  if (!orderNo || !productTitle || !amount || !statusText) return null
  return {
    koshopType: 'order_card',
    orderId: String(order.id),
    orderNo,
    productTitle,
    amount,
    statusText,
    createdAt: String(order.createdAt ?? ''),
    text: '[订单] ' + orderNo,
  }
}

export function buildVerifiedProductCard(payload, product) {
  const requestedId = String(payload?.productId ?? '').trim()
  if (!product || !requestedId || String(product.id ?? '') !== requestedId) return null
  const title = String(product.title ?? '').trim()
  if (!title) return null
  const id = String(product.id)
  return {
    koshopType: 'product_card',
    productId: id,
    title,
    price: String(product.price ?? '0.00'),
    cover: String(product.cover ?? ''),
    url: '/products/' + encodeURIComponent(id),
    text: '[商品] ' + title,
  }
}
