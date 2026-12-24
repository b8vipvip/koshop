import { productAPI } from '../api'
import type { CartItem } from '../stores/cart'

interface CartStoreLike {
  items: CartItem[]
  patchItem: (productId: number, skuId: number | undefined, patch: Partial<CartItem>) => void
}

const normalizeStockNumber = (value: unknown) => {
  const numberValue = Number(value)
  if (!Number.isFinite(numberValue)) return 0
  return Math.max(Math.floor(numberValue), 0)
}

const normalizeManualStockTotal = (value: unknown) => {
  const numberValue = Number(value)
  if (!Number.isFinite(numberValue)) return 0
  const integerValue = Math.floor(numberValue)
  if (integerValue === -1) return -1
  return Math.max(integerValue, 0)
}

const normalizeSkuCode = (value: unknown) => String(value || '').trim().toUpperCase()

const normalizeOptionalLimitNumber = (value: unknown) => {
  const numberValue = Number(value)
  if (!Number.isFinite(numberValue)) return undefined
  const integerValue = Math.floor(numberValue)
  if (integerValue <= 0) return undefined
  return integerValue
}

// cartItemPurchaseLimit 返回购物车项的单次最大购买上限（无限制时返回 null）。
export const cartItemPurchaseLimit = (item: Pick<CartItem, 'maxPurchaseQuantity'>) =>
  normalizeOptionalLimitNumber(item.maxPurchaseQuantity) ?? null

// cartItemPurchaseMin 返回购物车项的单次最小购买下限（默认 1）。
export const cartItemPurchaseMin = (item: Pick<CartItem, 'minPurchaseQuantity'>) => {
  const minimum = normalizeOptionalLimitNumber(item.minPurchaseQuantity)
  return minimum && minimum > 0 ? minimum : 1
}

const exactPositiveId = (value: unknown): number | null => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value))) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

const resolveActiveSkus = (product: any) => {
  const rows = Array.isArray(product?.skus) ? product.skus : []
  return rows.filter((sku: any) => (sku?.is_active === true || sku?.is_active === 1) && exactPositiveId(sku?.id) !== null)
}

const resolveMatchedSku = (item: CartItem, activeSkus: any[]) => {
  const raw = item.skuId
  const skuId = exactPositiveId(raw)
  if (raw !== undefined && raw !== null && raw !== 0) {
    // An explicit SKU ID is authoritative. A removed SKU may have the same
    // code as a replacement; neither code nor single-SKU fallback authorizes
    // rewriting the old line's stock metadata.
    if (skuId === null) return null
    const matches = activeSkus.filter(sku => exactPositiveId(sku?.id) === skuId)
    return matches.length === 1 ? matches[0] : null
  }

  // The legacy checkout without a SKU ID sends no code to the order API.
  // Only a genuinely single active SKU can be safely inferred.
  if (activeSkus.length !== 1) return null
  const skuCode = normalizeSkuCode(item.skuCode)
  return !skuCode || normalizeSkuCode(activeSkus[0]?.sku_code) === skuCode ? activeSkus[0] : null
}

const shouldEnforceSkuStock = (product: any, sku: any) => {
  if (!product || !sku) return false
  const type = String(product?.fulfillment_type || '').trim()
  if (type === 'auto') return true
  if (type === 'upstream') return true
  if (type !== 'manual') return false
  const total = normalizeManualStockTotal(sku?.manual_stock_total)
  if (total === -1) return false
  return true
}

const refreshOwners = new WeakMap<CartStoreLike, symbol>()

export const refreshCartStockSnapshots = async (cartStore: CartStoreLike) => {
  const owner = Symbol()
  refreshOwners.set(cartStore, owner)
  const items = Array.isArray(cartStore.items) ? cartStore.items : []
  const snapshots = items.map(item => ({
    item, productId: item.productId, skuId: item.skuId, skuCode: item.skuCode,
    slug: String(item.slug || '').trim(), updatedAt: item.skuStockSnapshotAt,
  }))
  if (snapshots.length === 0) return

  const slugSet = new Set<string>()
  for (const snapshot of snapshots) {
    if (snapshot.slug && exactPositiveId(snapshot.productId) !== null) slugSet.add(snapshot.slug)
  }
  if (slugSet.size === 0) return

  const productMap = new Map<string, any>()
  const requests = Array.from(slugSet).map(async (slug) => {
    try {
      const response = await productAPI.detail(slug)
      const product = response.data?.data
      if (product) {
        productMap.set(slug, product)
      }
    } catch {
      // 忽略单个商品刷新失败，避免影响整体页面可用性
    }
  })

  await Promise.all(requests)

  for (const snapshot of snapshots) {
    if (refreshOwners.get(cartStore) !== owner) return
    const { item, slug } = snapshot
    const currentItems = Array.isArray(cartStore.items) ? cartStore.items : []
    if (!currentItems.includes(item) || item.productId !== snapshot.productId || item.skuId !== snapshot.skuId
      || item.skuCode !== snapshot.skuCode || String(item.slug || '').trim() !== slug || item.skuStockSnapshotAt !== snapshot.updatedAt) continue
    const product = productMap.get(slug)
    const productId = exactPositiveId(snapshot.productId)
    if (productId === null || exactPositiveId(product?.id) !== productId) continue

    const activeSkus = resolveActiveSkus(product)
    if (activeSkus.length === 0) continue

    const matchedSku = resolveMatchedSku(item, activeSkus)
    if (!matchedSku) continue

    const manualStockTotal = normalizeManualStockTotal(matchedSku?.manual_stock_total)
    const manualStockLocked = normalizeStockNumber(matchedSku?.manual_stock_locked)
    const manualStockSold = normalizeStockNumber(matchedSku?.manual_stock_sold)
    const autoStockAvailable = normalizeStockNumber(matchedSku?.auto_stock_available)
    const upstreamStock = normalizeManualStockTotal(matchedSku?.upstream_stock)
    const skuStockEnforced = shouldEnforceSkuStock(product, matchedSku)

    try {
      cartStore.patchItem(item.productId, item.skuId, {
        skuCode: String(matchedSku?.sku_code || item.skuCode || ''),
        skuSpecValues: (matchedSku?.spec_values && typeof matchedSku.spec_values === 'object')
          ? matchedSku.spec_values
          : item.skuSpecValues,
        skuManualStockTotal: manualStockTotal,
        skuManualStockLocked: manualStockLocked,
        skuManualStockSold: manualStockSold,
        skuAutoStockAvailable: autoStockAvailable,
        skuUpstreamStock: upstreamStock,
        skuStockEnforced,
        skuStockSnapshotAt: new Date().toISOString(),
        minPurchaseQuantity: normalizeOptionalLimitNumber(product?.min_purchase_quantity),
        maxPurchaseQuantity: normalizeOptionalLimitNumber(product?.max_purchase_quantity),
      })
    } catch {
      // Stock refresh is best effort; one unavailable local cart write
      // must not prevent the remaining independent lines from refreshing.
    }
  }
}
