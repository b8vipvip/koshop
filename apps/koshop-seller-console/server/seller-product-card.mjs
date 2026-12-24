import { buildVerifiedProductCard } from './chat-card-policy.mjs'
import { normalizeProduct } from './dujiao-adapter.mjs'

// A catalog display adapter may intentionally have defaults. Those defaults
// must never become authoritative customer-visible product-card data.
export function sellerCatalogId(value) {
  // Dujiao's native product ID is uint; lookup uses the canonical decimal
  // ID, while product navigation separately uses the server-owned slug.
  const id=typeof value==='string'?value:Number.isSafeInteger(value)&&value>0?String(value):''
  return /^[1-9]/.test(id)&&!/[^0-9]/.test(id)&&id.length<=20&&(id.length<20||id<='18446744073709551615')?id:''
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
function exactPrice(value) {
  // Native Money is a decimal(20,2) string. Preserve cents without converting
  // to a floating-point number; only retain unambiguous legacy numeric values.
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 1e12) return null
    value=String(value)
  }
  if (typeof value !== 'string') return null
  const match=/^(\d{1,18})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  return match[1].replace(/^0+(?=\d)/,'')+'.'+(match[2]??'').padEnd(2,'0')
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
  const price=exactPrice(Object.hasOwn(raw,'price_amount')?raw.price_amount:raw.price??raw.amount??raw.sale_price)
  if (!title || price===null) return null
  const normalized=normalizeProduct(raw)
  const card=buildVerifiedProductCard({productId:id},{...normalized,id,title,price,cover:safeCover(normalized.cover)})
  if (!card) return null
  // Product detail is keyed by the native slug, not by the database ID.
  const slug=typeof raw.slug==='string'?raw.slug.trim():''
  card.url=slug&&slug.length<=200&&slug!=='.'&&slug!=='..'&&!/[\\/\u0000-\u001f\u007f]/.test(slug)?'/products/'+encodeURIComponent(slug):''
  return card
}


// Only active, authoritative catalog cards appear in the conversation picker.
// Do not return cost price, full SKU records or fulfillment configuration.
export function sellerProductPickerItem(raw){
  const id=sellerCatalogId(raw?.id)
  if(!id)return null
  const card=buildVerifiedSellerCatalogCard({productId:id},raw)
  if(!card)return null
  const {title,price,cover,url}=card
  return {id,title,price,cover,url}
}
