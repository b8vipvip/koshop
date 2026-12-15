import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('seller card endpoint verifies the target chat buyer and fetches server catalog records', () => {
  const server = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes("if(a==='cards')"))
  assert.ok(server.includes("Number(ctx.koshop_identity_verified)!==1"))
  assert.ok(server.includes("findOwnedOrder(listOf(raw),input.orderId,userId,guestOrderIds)"))
  assert.ok(server.includes("buildVerifiedOrderCard(input,normalizeOrder(order))"))
  assert.ok(server.includes("paths.productDetail.replace(':id',encodeURIComponent(productId))"))
  assert.ok(server.includes("buildVerifiedProductCard(input,normalizeProduct(unwrap(raw)))"))
})
