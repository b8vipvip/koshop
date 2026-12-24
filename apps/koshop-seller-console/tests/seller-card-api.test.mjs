import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildVerifiedSellerCatalogCard, sellerCatalogId } from '../server/seller-product-card.mjs'
import { buildVerifiedProductCard } from '../server/chat-card-policy.mjs'
import { normalizeProduct } from '../server/dujiao-adapter.mjs'

test('seller card endpoint verifies the target chat buyer and fetches server catalog records', () => {
  const server = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes("if(a==='cards')"))
  assert.equal((server.match(/verifiedOrderScope\(ctx\)/g) || []).length, 2)
  assert.ok(server.includes("filterOwnedOrders(listOf(raw),uid,guests)"))
  assert.ok(server.includes("findOwnedOrder(listOf(raw),input.orderId,userId,guestOrderIds)"))
  assert.ok(server.includes("buildVerifiedOrderCard(input,normalizeOrder(order))"))
  assert.ok(server.includes("paths.productDetail.replace(':id',encodeURIComponent(productId))"))
  assert.ok(server.includes("const productId=sellerCatalogId(input.productId)"))
  assert.ok(server.includes("buildVerifiedSellerCatalogCard(input,unwrap(raw))"))
})

test('seller catalog card uses explicit active state, real localized title, price and exact ID', () => {
  const raw={id:9,is_active:true,title:{'zh-CN':'真实商品'},price_amount:'88.50',images:['/uploads/a.png']}
  const result=buildVerifiedSellerCatalogCard({productId:'9',title:'forged',price:'0.00'},raw)
  assert.equal(result.title,'真实商品')
  assert.equal(result.price,'88.50')
  assert.equal(result.cover,'/uploads/a.png?v=9')
  assert.equal(result.url,'/products/9')
  assert.equal(sellerCatalogId([9]),'')
  assert.equal(sellerCatalogId(true),'')
  assert.equal(buildVerifiedSellerCatalogCard({productId:[9]},raw),null)
  assert.equal(buildVerifiedSellerCatalogCard({productId:'10'},raw),null)
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,id:null,ID:9}),null)
  const invalid=[
    {...raw,is_active:false},{...raw,is_active:undefined},{...raw,is_active:'false'},
    {...raw,title:null},{...raw,title:{'zh-CN':{}}},{...raw,price_amount:null},
    {...raw,price_amount:'not a price'},{...raw,price_amount:-1},{...raw,price_amount:false},
  ]
  for(const product of invalid)assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},product),null)
  const free=buildVerifiedSellerCatalogCard({productId:'9'},{...raw,price_amount:'0.00'})
  assert.equal(free.price,'0.00')
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,images:['javascript:alert(1)']}).cover,'')
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,images:['//external.invalid/foo.png']}).cover,'')
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,images:['https://fixture:fixture@external.invalid/foo.png']}).cover,'')
})

test('legacy normalization would create an unpublished or zero-priced placeholder card', () => {
  for(const raw of [{id:9,is_active:false,title:'fixture',price:'10'},{id:9}]) {
    assert.ok(buildVerifiedProductCard({productId:'9'},normalizeProduct(raw)),'Old route constructed a card')
    assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},raw),null)
  }
})

test('BFF passes only server-derived registered or exact guest order proof to the locked seller card path',()=>{
  const server=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  assert.ok(server.includes("if(uid){card.koshopOrderAuthorization={kind:'registered',userId:uid}}"))
  assert.ok(server.includes("guests.find(value=>value===card.orderId||value===card.orderNo)"))
  assert.ok(server.includes("card.koshopOrderAuthorization={kind:'guest',proof}"))
})
