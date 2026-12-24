import assert from 'node:assert/strict'
import test from 'node:test'
import { buildVerifiedOrderCard, buildVerifiedProductCard, findOwnedOrder, filterOwnedOrders, verifiedOrderScope } from '../server/chat-card-policy.mjs'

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

test('registered order list and card lookup share verified ownership with no guest fallback', () => {
  for (const ctx of [
    { koshop_user_id: '7', koshop_guest_order_ids: ['101'] },
    { koshop_user_id: '7', koshop_identity_verified: 0 },
    { koshop_user_id: '7', koshop_identity_verified: [1] },
    { koshop_user_id: ['7'], koshop_identity_verified: 1 },
    { koshop_user_id: 9007199254740992, koshop_identity_verified: 1 },
  ]) {
    assert.deepEqual(verifiedOrderScope(ctx), { allowed: false, userId: '', guestOrderIds: [] })
  }
  const scope = verifiedOrderScope({ koshop_user_id: '7', koshop_identity_verified: 1, koshop_guest_order_ids: ['202'] })
  assert.deepEqual(scope, { allowed: true, userId: '7', guestOrderIds: [] })
  const candidates = [...orders, {id:303,user_id:0,user:{id:7}}, {id:404,user_id:[7]}, {id:505,user:{id:7}}]
  assert.deepEqual(filterOwnedOrders(candidates,scope.userId,scope.guestOrderIds).map(x=>x.id), [101,505])
  assert.equal(findOwnedOrder(candidates,303,scope.userId,scope.guestOrderIds),null)
  assert.equal(findOwnedOrder(candidates,404,scope.userId,scope.guestOrderIds),null)
  assert.deepEqual(verifiedOrderScope({koshop_user_id:'',koshop_guest_order_ids:'101'}), {allowed:true,userId:'',guestOrderIds:[]})
  const guest = verifiedOrderScope({koshop_user_id:'',koshop_guest_order_ids:['KS-101',null,[202]]})
  assert.deepEqual(guest.guestOrderIds,['KS-101'])
  assert.deepEqual(filterOwnedOrders(orders,guest.userId,guest.guestOrderIds).map(x=>x.id),[101])
})

test('explicit null owner or nested ID cannot be substituted by another ownership field', () => {
  const fixtures=[
    {id:1,user_id:null,user:{id:7},buyer_id:7},
    {id:2,user_id:undefined,user:{id:7}},
    {id:3,user_id:'',user:{id:7}},
    {id:4,user:{id:null},buyer_id:7},
    {id:5,user:{id:7}},
    {id:6,buyer_id:7},
    {id:7,user_id:7,user:{id:8}},
    {id:8,user_id:8,user:{id:7}},
  ]
  assert.deepEqual(filterOwnedOrders(fixtures,'7').map(x=>x.id),[5,6,7])
  for(const id of [1,2,3,4,8])assert.equal(findOwnedOrder(fixtures,id,'7'),null)
})

test('order ownership and selected card IDs use exact native positive uint64',()=>{
 const max='18446744073709551615',overflow='18446744073709551616'
 const rows=[{id:max,user_id:max,order_no:'MAX'},{id:'8',user_id:overflow,order_no:'OVER'},{id:'01',user_id:max,order_no:'ALIAS'}]
 assert.deepEqual(verifiedOrderScope({koshop_user_id:overflow,koshop_identity_verified:1,koshop_guest_order_ids:['MAX']}),{allowed:false,userId:'',guestOrderIds:[]})
 assert.deepEqual(filterOwnedOrders(rows,max).map(row=>row.id),[max])
 assert.deepEqual(filterOwnedOrders(rows,overflow,['MAX']),[])
 assert.equal(findOwnedOrder(rows,' '+max,max),null)
 assert.equal(findOwnedOrder(rows,max,max)?.id,max)
 assert.equal(buildVerifiedProductCard({productId:' 9'},{id:9,title:'fixture'}),null)
 assert.equal(buildVerifiedOrderCard({orderId:' 101'},{id:101,orderNo:'fixture',productTitle:'fixture',amount:'1.00',statusText:'paid'}),null)
})
