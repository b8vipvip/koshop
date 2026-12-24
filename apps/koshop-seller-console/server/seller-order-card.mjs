import { buildVerifiedOrderCard } from './chat-card-policy.mjs'
import { normalizeOrder } from './dujiao-adapter.mjs'

const field=(raw,...keys)=>{
  for(const key of keys)if(Object.hasOwn(raw,key))return raw[key]
}
function titleOf(value){
  if(typeof value==='string')return value.trim()
  if(!value||typeof value!=='object'||Array.isArray(value))return ''
  for(const key of ['zh-CN','zh_CN','zh','zh-TW','zh_TW','en-US','en']){
    if(typeof value[key]==='string'&&value[key].trim())return value[key].trim()
  }
  return Object.values(value).find(v=>typeof v==='string'&&v.trim())?.trim()??''
}
function exactOrderAmount(value){
  // Native Go Money marshals decimal(20,2) as a string. Preserve every
  // cent without passing through IEEE-754, including values above 2^53.
  if(typeof value==='string'){
    const match=/^(\d{1,18})(?:\.(\d{1,2}))?$/.exec(value.trim())
    if(!match)return null
    return match[1].replace(/^0+(?=\d)/,'')+'.'+(match[2]??'').padEnd(2,'0')
  }
  if(typeof value!=='number'||!Number.isFinite(value)||value<0||!Number.isSafeInteger(Math.round(value*100)))return null
  const fixed=value.toFixed(2)
  return Number(fixed)===value?fixed:null
}
// The native Go Order.ID is uint; never coerce an unsafe JS number or
// arbitrary path segment into an authoritative order-detail lookup.
export function sellerOrderLookupId(value){
  const id=typeof value==='string'?value:Number.isSafeInteger(value)&&value>0?String(value):''
  return /^[1-9]/.test(id)&&!/[^0-9]/.test(id)&&id.length<=20&&(id.length<20||id<='18446744073709551615')?id:''
}
export function buildVerifiedSellerOrderCard(payload,raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const id=typeof raw.id==='string'?raw.id:Number.isSafeInteger(raw.id)&&raw.id>0?String(raw.id):''
  const requested=typeof payload?.orderId==='string'?payload.orderId:Number.isSafeInteger(payload?.orderId)&&payload.orderId>0?String(payload.orderId):''
  if(!id||id!==requested)return null
  const orderNo=field(raw,'order_no','order_sn','orderNo','trade_no')
  if(typeof orderNo!=='string'||!orderNo.trim())return null
  const status=field(raw,'status','order_status')
  if(typeof status!=='string'||!status.trim())return null
  const first=Array.isArray(raw.items)?raw.items[0]:null
  const productTitle=[raw.product_title,raw.goods_name,raw.product_name,raw.product?.title,first?.product_title,first?.title].map(titleOf).find(Boolean)
  const amount=exactOrderAmount(field(raw,'total_amount','amount','price'))
  if(!productTitle||amount===null)return null
  const normalized=normalizeOrder({...raw,status:status.trim()})
  return buildVerifiedOrderCard({orderId:requested},{...normalized,id,orderNo:orderNo.trim(),productTitle,amount})
}


// Chat card pickers need only the verified card preview, not customer contact,
// delivery credentials, internal order items, payments or operation logs.
export function sellerOrderPickerItem(raw){
  const id=sellerOrderLookupId(raw?.id)
  if(!id)return null
  const card=buildVerifiedSellerOrderCard({orderId:id},raw)
  if(!card)return null
  const {orderNo,productTitle,amount,statusText,createdAt}=card
  return {id,orderNo,productTitle,amount,statusText,createdAt}
}
