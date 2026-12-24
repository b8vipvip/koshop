import { buildVerifiedProductCard } from './chat-card-policy.mjs'
import { normalizeProduct } from './dujiao-adapter.mjs'

// A catalog display adapter may intentionally have defaults. Those defaults
// must never become authoritative customer-visible product-card data.
export function sellerCatalogId(value) {
  if (typeof value !== 'string' && !(Number.isSafeInteger(value) && value > 0)) return ''
  const id = String(value).trim()
  return id && id.length <= 80 && !/[\u0000-\u001f\u007f]/.test(id) ? id : ''
}
function isExplicitlyActive(value) {
  return value === true || value === 1 || (typeof value === 'string' && ['1','true','yes','on'].includes(value.trim().toLowerCase()))
}
function titleOf(value) {
  if (typeof value === 'string') return value.trim()
  if (!value || typeof value !== 'object') return ''
  for (const key of ['zh-CN','zh_CN','zh','zh-TW','zh_TW','en-US','en']) {
    if (typeof value[key] === 'string' && value[key].trim()) return value[key].trim()
  }
  return Object.values(value).find(v=>typeof v==='string'&&v.trim())?.trim() ?? ''
}
function validPrice(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return false
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim())) return false
  const numeric=Number(value)
  return Number.isFinite(numeric)&&numeric>=0&&Number.isSafeInteger(Math.round(numeric*100))
}
function safeCover(value) {
  if (typeof value !== 'string') return ''
  const url=value.trim()
  if (!url || url.length>2048 || /[\\\u0000-\u001f\u007f]/.test(url)) return ''
  if (url.startsWith('/')&&!url.startsWith('//')) return url
  try {
    const parsed=new URL(url)
    return ['https:','http:'].includes(parsed.protocol)&&parsed.hostname&&!parsed.username&&!parsed.password?url:''
  } catch { return '' }
}
export function buildVerifiedSellerCatalogCard(payload, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id=sellerCatalogId(payload?.productId)
  if (!id || id!==sellerCatalogId(Object.hasOwn(raw,'id')?raw.id:raw.ID)) return null
  if (!Object.hasOwn(raw,'is_active') || !isExplicitlyActive(raw.is_active)) return null
  const title=titleOf(raw.title??raw.name??raw.goods_name??raw.product_name)
  const price=raw.price_amount??raw.price??raw.amount??raw.sale_price
  if (!title || !validPrice(price)) return null
  const normalized=normalizeProduct(raw)
  return buildVerifiedProductCard({productId:id},{...normalized,id,title,price:Number(price).toFixed(2),cover:safeCover(normalized.cover)})
}
