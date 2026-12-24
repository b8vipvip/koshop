// Accept IDs without coercing arrays, booleans or unsafe JavaScript numbers.
function exactId(value) {
  return typeof value === 'string' ? value : Number.isSafeInteger(value) ? String(value) : ''
}

function exactNativeId(value){
  const id=exactId(value)
  return /^[1-9]/.test(id)&&!/[^0-9]/.test(id)&&id.length<=20&&(id.length<20||id<='18446744073709551615')?id:''
}

export function verifiedOrderScope(context) {
  const raw = context?.koshop_user_id
  const guestOrderIds = (Array.isArray(context?.koshop_guest_order_ids) ? context.koshop_guest_order_ids : [])
    .map(exactId).filter(id => id.length > 0)
  if (raw === undefined || raw === null || raw === '') {
    return { allowed: true, userId: '', guestOrderIds }
  }
  const userId=exactNativeId(raw)
  const verified = context?.koshop_identity_verified
  if (!userId || (verified !== 1 && verified !== '1')) {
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
  const userId=exactNativeId(verifiedUserId)
  if(verifiedUserId!==undefined&&verifiedUserId!==null&&verifiedUserId!==''&&!userId)return []
  const guestIds = new Set((Array.isArray(guestOrderIds) ? guestOrderIds : []).map(exactId).filter(Boolean))
  return (Array.isArray(orders) ? orders : []).filter(order => {
    if (!order || typeof order !== 'object' || !exactNativeId(order.id)) return false
    if (userId) {
      // An explicitly present owner cannot be overridden by a nested fallback.
      const nested = order.user
      const owner = Object.hasOwn(order, 'user_id') ? order.user_id
        : nested && typeof nested === 'object' && Object.hasOwn(nested, 'id') ? nested.id : order.buyer_id
      const ownerId=exactNativeId(owner)
      return ownerId === userId
    }
    return guestIds.has(exactId(order.id)) || guestIds.has(exactId(order.order_no))
  })
}

export function findOwnedOrder(orders, requestedId, verifiedUserId, guestOrderIds = []) {
  const id=exactNativeId(requestedId)
  if(!id)return null
  return filterOwnedOrders(orders, verifiedUserId, guestOrderIds)
    .find(order => exactNativeId(order.id) === id) || null
}

export function buildVerifiedOrderCard(payload, order) {
  const requestedId=exactNativeId(payload?.orderId)
  if(!order||!requestedId||exactNativeId(order.id)!==requestedId)return null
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
  const requestedId=exactNativeId(payload?.productId)
  if(!product||!requestedId||exactNativeId(product.id)!==requestedId)return null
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
