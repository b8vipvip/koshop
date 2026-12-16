import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeDashboard, normalizeProduct, safeSettings } from '../server/dujiao-adapter.mjs'

test('dashboard adapter preserves real zero and marks absent metrics unavailable', () => {
  const data = normalizeDashboard({ today_revenue: 0, today_orders: '0', low_stock_products: 0 })
  assert.equal(data.todayPaidAmount, 0)
  assert.equal(data.todayOrders, 0)
  assert.equal(data.lowStock, 0)
  assert.equal(data.pendingPayment, null)
  assert.equal(data.pendingDelivery, null)
  assert.equal(data.todayVisitors, null)
})

test('product active flags parse string booleans and stock rejects malformed numbers', () => {
  assert.equal(normalizeProduct({ id: 1, is_active: 'false', stock: '4' }).status, 'off_sale')
  assert.equal(normalizeProduct({ id: 2, is_active: '0' }).status, 'off_sale')
  assert.equal(normalizeProduct({ id: 3, is_active: 'true' }).status, 'on_sale')
  assert.equal(normalizeProduct({ id: 4, manual_stock_total: 'bad', auto_stock_available: 'bad' }).stock, 0)
})

test('settings flags do not treat string zero or false as configured', () => {
  const settings = safeSettings({ payment_configured: '0', fulfillment_configured: 'false' })
  assert.equal(settings.paymentConfigured, false)
  assert.equal(settings.fulfillmentConfigured, false)
})
