import assert from 'node:assert/strict'
import test from 'node:test'
import { buildVerifiedOrderCard, buildVerifiedProductCard, findOwnedOrder } from '../server/chat-card-policy.mjs'

const orders = [
  { id: 101, user_id: 7, order_no: 'KS-101', amount: '129.90' },
  { id: 202, user_id: 8, order_no: 'KS-202', amount: '9.90' },
]

test('finds only orders owned by the verified buyer for the target chat', () => {
  assert.equal(findOwnedOrder(orders, 101, '7')?.id, 101)
  assert.equal(findOwnedOrder(orders, 202, '7'), null)
  assert.equal(findOwnedOrder(orders, 101, '8'), null)
  assert.equal(findOwnedOrder(orders, '', '7'), null)
})

test('guest orders require an explicit server-stored guest order proof', () => {
  assert.equal(findOwnedOrder(orders, 101, '', ['101'])?.id, 101)
  assert.equal(findOwnedOrder(orders, 202, '', ['101']), null)
  assert.equal(findOwnedOrder(orders, 202, '', []), null)
})

test('order card fields come from the normalized server order, not browser payload', () => {
  const card = buildVerifiedOrderCard({
    orderId: '101',
    orderNo: 'FORGED',
    productTitle: 'Free item',
    amount: '0.01',
    statusText: '已退款',
    createdAt: '1900-01-01',
    text: 'fake',
  }, {
    id: 101,
    orderNo: 'KS-101',
    productTitle: 'Verified item',
    amount: '129.90',
    statusText: '已支付',
    createdAt: '2026-12-15 10:00:00',
  })
  assert.deepEqual(card, {
    koshopType: 'order_card',
    orderId: '101',
    orderNo: 'KS-101',
    productTitle: 'Verified item',
    amount: '129.90',
    statusText: '已支付',
    createdAt: '2026-12-15 10:00:00',
    text: '[订单] KS-101',
  })
  assert.equal(buildVerifiedOrderCard({ orderId: '999' }, { id: 101 }), null)
})

test('product cards use the server catalog record and internal product URL', () => {
  const card = buildVerifiedProductCard({
    productId: '9',
    title: 'Forged title',
    price: '0.01',
    cover: 'javascript:alert(1)',
    url: 'https://evil.example',
  }, {
    id: 9,
    title: 'Catalog product',
    price: '88.00',
    cover: 'https://cdn.example/product.jpg',
  })
  assert.deepEqual(card, {
    koshopType: 'product_card',
    productId: '9',
    title: 'Catalog product',
    price: '88.00',
    cover: 'https://cdn.example/product.jpg',
    url: '/products/9',
    text: '[商品] Catalog product',
  })
  assert.equal(buildVerifiedProductCard({ productId: '10' }, { id: 9, title: 'Catalog product' }), null)
})
