export function findOwnedOrder(orders, requestedId, verifiedUserId, guestOrderIds = []) {
  const id = String(requestedId ?? '').trim()
  if (!id || id.length > 80) return null
  const userId = String(verifiedUserId ?? '').trim()
  const guestIds = new Set((Array.isArray(guestOrderIds) ? guestOrderIds : []).map(value => String(value)))
  return (Array.isArray(orders) ? orders : []).find(order => {
    if (String(order?.id ?? '') !== id) return false
    if (userId) {
      const ownerId = String(order?.user_id ?? order?.user?.id ?? order?.buyer_id ?? '')
      return ownerId === userId
    }
    return guestIds.has(id) || guestIds.has(String(order?.order_no ?? ''))
  }) || null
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
