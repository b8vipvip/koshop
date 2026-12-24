const pick=(o,...ks)=>ks.map(k=>o?.[k]).find(v=>v!==undefined&&v!==null)

function localize(v){
  if(v===undefined||v===null)return ''
  if(typeof v==='string'||typeof v==='number'||typeof v==='boolean')return String(v)
  if(Array.isArray(v))return v.map(localize).filter(Boolean).join(' / ')
  if(typeof v==='object'){
    return v['zh-CN']||v['zh_CN']||v.zh||v['zh-TW']||v['zh_TW']||v['en-US']||v.en||Object.values(v).find(x=>typeof x==='string'&&x.trim())||''
  }
  return String(v)
}

const numericOrNull=v=>{if(v===undefined||v===null||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null}
const booleanOrNull=v=>{if(typeof v==='boolean')return v;if(typeof v==='number')return v!==0;if(typeof v==='string'){const s=v.trim().toLowerCase();if(['1','true','yes','on','active','enabled'].includes(s))return true;if(['0','false','no','off','inactive','disabled',''].includes(s))return false}return null}

const time=v=>{
  if(!v)return ''
  const s=String(v)
  if(/Z$|T/.test(s)){
    const d=new Date(s)
    if(!Number.isNaN(d.getTime()))return d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
  }
  return s
}

export function normalizeStatus(v){
  v=typeof v==='string'?v.trim().toLowerCase():''
  const states={
    pending:'pending_payment',
    unpaid:'pending_payment',
    pending_payment:'pending_payment',
    paid:'paid',
    processing:'pending_delivery',
    fulfilling:'fulfilling',
    partially_delivered:'partially_delivered',
    partially_refunded:'partially_refunded',
    pending_delivery:'pending_delivery',
    delivered:'delivered',
    completed:'completed',
    closed:'closed',
    cancelled:'closed',
    canceled:'closed',
    refunded:'refunded'
  }
  return Object.hasOwn(states,v)?states[v]:'unknown'
}

const statusText=s=>({
  pending_payment:'待付款',
  paid:'已支付',
  pending_delivery:'待发货',
  fulfilling:'发货中',
  partially_delivered:'部分发货',
  partially_refunded:'部分退款',
  delivered:'已发货',
  completed:'已完成',
  closed:'已关闭',
  refunded:'已退款',
  unknown:'未确认'
})[s]||'未确认'

export function normalizePagination(raw={},fallback={}){
  const p=raw.pagination||raw.meta||raw
  const positiveInteger=(value,defaultValue)=>{
    if(value===undefined||value===null||value==='')return defaultValue
    const n=Number(value)
    return Number.isSafeInteger(n)&&n>0?n:defaultValue
  }
  const nonNegativeInteger=(value,defaultValue=0)=>{
    if(value===undefined||value===null||value==='')return defaultValue
    const n=Number(value)
    return Number.isSafeInteger(n)&&n>=0?n:defaultValue
  }
  return {
    page:positiveInteger(p.page??p.current_page??p.currentPage,fallback.page??1),
    pageSize:positiveInteger(p.page_size??p.pageSize??p.per_page??p.perPage,fallback.pageSize??20),
    total:nonNegativeInteger(p.total??p.total_count??p.totalCount,0)
  }
}

// Native Go PageResponse has data: [] and pagination beside it. Preserve
// that outer metadata; only use nested legacy metadata when it is absent.
export function normalizeVerifiedSellerPage(raw,itemCount){
  const data=unwrap(raw)
  const object=x=>Boolean(x&&typeof x==='object'&&!Array.isArray(x))
  const own=(x,key)=>object(x)&&Object.hasOwn(x,key)
  const p=own(raw,'pagination')?raw.pagination:own(raw,'meta')?raw.meta
    :own(data,'pagination')?data.pagination:own(data,'meta')?data.meta
    :own(raw,'total')||own(raw,'total_count')||own(raw,'totalCount')?raw:data
  const invalid=()=>Object.assign(Error('Dujiao Admin 分页响应格式异常，请稍后重试'),{status:502})
  if(!object(p))throw invalid()
  const get=(...keys)=>{for(const key of keys)if(Object.hasOwn(p,key))return p[key]}
  const integer=(value,min)=>{
    if(typeof value!=='number'&&!(typeof value==='string'&&/^\d+$/.test(value)))throw invalid()
    const n=Number(value)
    if(!Number.isSafeInteger(n)||n<min)throw invalid()
    return n
  }
  const page=integer(get('page','current_page','currentPage'),1)
  const pageSize=integer(get('page_size','pageSize','per_page','perPage'),1)
  const total=integer(get('total','total_count','totalCount'),0)
  if(!Number.isSafeInteger(itemCount)||itemCount<0||itemCount>pageSize||
    itemCount>0&&BigInt(page-1)*BigInt(pageSize)+BigInt(itemCount)>BigInt(total))throw invalid()
  return {page,pageSize,total}
}

export function verifiedSellerDetail(raw,requested){
  const data=unwrap(raw)
  const id=data&&typeof data==='object'&&!Array.isArray(data)?(Object.hasOwn(data,'id')?data.id:data.ID):null
  const actual=typeof id==='string'&&id.trim()===id&&id? id:Number.isSafeInteger(id)&&id>0?String(id):''
  if(!actual||actual!==requested)throw Object.assign(Error('Dujiao Admin 详情响应与当前记录不匹配'),{status:502})
  return data
}

export function unwrap(raw){
  return raw?.data?.data??raw?.data??raw
}

export function listOf(raw){
  const d=unwrap(raw)
  // An upstream contract error is not a real empty order/product/payment list.
  // Only an explicit list is authoritative; invalid earlier fields must not
  // be hidden behind a second fallback field.
  let items=Array.isArray(d)?d:null
  if(items===null&&d&&typeof d==='object'){
    for(const key of ['items','list','records']){
      if(Object.hasOwn(d,key)){items=d[key];break}
    }
  }
  if(!Array.isArray(items)||items.some(row=>!row||typeof row!=='object'||Array.isArray(row))){
    throw Object.assign(Error('Dujiao Admin 列表响应格式异常，请稍后重试'),{status:502})
  }
  return items
}

function explicitStock(value,unlimited=false){
  if(typeof value!=='number'&&!(typeof value==='string'&&/^-?\d+$/.test(value.trim())))return null
  const n=Number(value)
  return Number.isSafeInteger(n)&&(n>=0||unlimited&&n===-1)?n:null
}
function explicitActive(value){
  if(value===true||value===1||typeof value==='string'&&['1','true','yes','on','active','enabled'].includes(value.trim().toLowerCase()))return true
  if(value===false||value===0||typeof value==='string'&&['0','false','no','off','inactive','disabled'].includes(value.trim().toLowerCase()))return false
  return null
}
function firstOwn(x,...keys){
  for(const key of keys)if(Object.hasOwn(x,key))return {present:true,value:x[key]}
  return {present:false,value:undefined}
}
function productStock(x){
  const mode=typeof x.fulfillment_type==='string'?x.fulfillment_type.trim().toLowerCase():''
  const direct=firstOwn(x,'stock','available_stock','inventory')
  const manual=firstOwn(x,'manual_stock_total')
  const auto=firstOwn(x,'auto_stock_available')
  const mapped=explicitActive(firstOwn(x,'is_mapped').value)===true
  // The native admin mapping handler computes product-level stock using only
  // active upstream SKU mappings. Local SKU records without a live binding
  // may still have historical stock. Never re-sum them for mapped products.
  if(mapped&&mode==='manual')return explicitStock(manual.value,true)
  if(mapped&&mode==='auto')return explicitStock(auto.value,true)
  if(mode==='manual'){
    // Dujiao reserves by subtracting from manual_stock_total on reservation,
    // and clears locked/adds sold on payment. total is already remaining.
    // Native stock filters use active SKU remaining totals when present.
    if(x.skus!=null&&!Array.isArray(x.skus))return null
    if(Array.isArray(x.skus)&&x.skus.length){
      let total=0,activeCount=0,unknown=false,unlimited=false
      for(const sku of x.skus){
        if(!sku||typeof sku!=='object'||Array.isArray(sku)){unknown=true;continue}
        const active=explicitActive(firstOwn(sku,'is_active','active').value)
        if(active===null){unknown=true;continue}
        if(!active)continue
        activeCount++
        const remaining=explicitStock(sku.manual_stock_total,true)
        if(remaining===-1)unlimited=true
        else if(remaining===null||!Number.isSafeInteger(total+remaining))unknown=true
        else total+=remaining
      }
      if(unlimited)return -1
      if(unknown)return null
      if(activeCount)return total
    }
    return manual.present?explicitStock(manual.value,true):explicitStock(direct.value,true)
  }
  if(mode==='auto')return auto.present?explicitStock(auto.value):explicitStock(direct.value)
  if(direct.present)return explicitStock(direct.value,true)
  // Legacy response without a fulfillment mode: only one explicit stock
  // source is unambiguous. Do not invent zero or count inactive inventories.
  if(!mode&&manual.present&&!auto.present)return explicitStock(manual.value,true)
  if(!mode&&auto.present&&!manual.present)return explicitStock(auto.value)
  return null
}

function imageUrl(value){
  if(typeof value==='string')return value
  if(!value||typeof value!=='object')return ''
  return String(pick(value,'url','image_url','imageUrl','src','path','original_url','full_url')||'')
}

function firstImage(x){
  const imgs=x.images
  if(Array.isArray(imgs)){
    const image=imgs.map(imageUrl).find(Boolean)
    if(image)return image
  }
  return imageUrl(pick(x,'cover','image','main_image','thumbnail'))
}

function versionedUploadUrl(url, version){
  if(!url)return ''
  const value=String(url)
  if(!value.startsWith('/uploads/'))return value
  if(value.includes('?'))return value
  const raw=String(version||Date.now())
  const v=encodeURIComponent(raw.replace(/[^0-9A-Za-z_-]/g,'').slice(0,32)||String(Date.now()))
  return `${value}?v=${v}`
}


function productMoney(value){
  const cents=financeCents(value)
  return cents===null||cents<0n?null:formatFinanceCents(cents)
}

export function normalizeProduct(x={}){
  const active=firstOwn(x,'is_active','active')
  const activeFlag=explicitActive(active.value)
  const rawStatus=String(pick(x,'status','product_status')??'').trim().toLowerCase()
  const inactiveStatus=['0','false','off','off_sale','offline','inactive','disabled','unpublished','下架']
  const activeStatus=['1','true','on','on_sale','online','active','enabled','published','上架']
  const status=activeFlag===null
    ? (!active.present&&inactiveStatus.includes(rawStatus)?'off_sale':!active.present&&activeStatus.includes(rawStatus)?'on_sale':'unknown')
    : (activeFlag?'on_sale':'off_sale')

  return {
    id:pick(x,'id','ID'),
    title:localize(pick(x,'title','name','goods_name','product_name'))||`商品 #${pick(x,'id','ID')||''}`,
    description:localize(pick(x,'description','content','detail')),
    price:productMoney(firstOwn(x,'price_amount','price','amount','sale_price').value),
    costPrice:productMoney(firstOwn(x,'cost_price_amount','cost_price').value),
    stock:productStock(x),
    status,
    statusText:status==='on_sale'?'上架':status==='off_sale'?'下架':'未确认',
    cover:versionedUploadUrl(firstImage(x),pick(x,'updated_at','updatedAt','id')),
    categoryName:localize(pick(x,'category_name','categoryName')||x.category?.name),
    category:x.category||null,
    skus:x.skus||x.variants||[],
    purchaseType:x.purchase_type||'',
    fulfillmentType:x.fulfillment_type||'',
    minPurchaseQuantity:x.min_purchase_quantity,
    maxPurchaseQuantity:x.max_purchase_quantity,
    createdAt:time(pick(x,'created_at','create_time','createdAt')),
    updatedAt:time(pick(x,'updated_at','update_time','updatedAt'))
  }
}

const paidOrderStates=new Set(['paid','pending_delivery','fulfilling','partially_delivered','delivered','completed','partially_refunded','refunded'])
function nonnegativeOrderCents(value){
  const cents=financeCents(value)
  return cents===null||cents<0n?null:cents
}
function exactOrderMoney(value){
  const cents=nonnegativeOrderCents(value)
  return cents===null?null:formatFinanceCents(cents)
}
function verifiedOrderPaidAmount(x,status,total){
  // The native order initializes online_paid_amount to the amount still due
  // before payment. Only settled order states establish actual payment.
  if(!paidOrderStates.has(status))return null
  const online=firstOwn(x,'online_paid_amount'),wallet=firstOwn(x,'wallet_paid_amount')
  if(online.present||wallet.present){
    const a=nonnegativeOrderCents(online.value),b=nonnegativeOrderCents(wallet.value)
    const expected=nonnegativeOrderCents(total)
    if(a===null||b===null||expected===null||a+b!==expected)return null
    return formatFinanceCents(a+b)
  }
  // Compatibility for an upstream which supplies an explicit settled amount.
  return exactOrderMoney(firstOwn(x,'paid_amount','pay_amount').value)
}
export function normalizeOrder(x={}){
  const status=normalizeStatus(firstOwn(x,'status','order_status').value)
  const amount=exactOrderMoney(firstOwn(x,'total_amount','amount','price').value)
  const payAmount=verifiedOrderPaidAmount(x,status,amount)
  const buyer=x.user||x.buyer||{}
  const firstItem=x.items?.[0]||{}
  return {
    id:pick(x,'id','ID'),
    orderNo:pick(x,'order_no','order_sn','orderNo','trade_no')||'',
    buyerName:pick(x,'buyer_name','buyerName')||x.user_display_name||buyer.display_name||buyer.username||buyer.email||'买家',
    buyerContact:pick(x,'buyer_contact','email','phone')||x.user_email||buyer.email||buyer.phone||'',
    productTitle:localize(pick(x,'product_title','goods_name','product_name')||x.product?.title||firstItem.product_title||firstItem.title),
    amount,
    payAmount,
    currency:financeCurrency(x.currency),
    refundedAmount:exactOrderMoney(firstOwn(x,'refunded_amount').value),
    status,
    statusText:statusText(status),
    payStatus:pick(x,'pay_status','payment_status')||(paidOrderStates.has(status)?'paid':status==='pending_payment'?'pending':'unknown'),
    deliveryStatus:pick(x,'delivery_status','fulfillment_status')||x.fulfillment?.status||(['delivered','completed'].includes(status)?'delivered':status==='partially_delivered'?'partially_delivered':['pending_payment','paid','pending_delivery','fulfilling'].includes(status)?'pending':'unknown'),
    createdAt:time(pick(x,'created_at','create_time','createdAt')),
    paidAt:time(pick(x,'paid_at','payment_time','paidAt')),
    buyer,
    items:x.items||[],
    payments:x.payments||[],
    fulfillment:x.fulfillment||x.fulfillments||null,
    logs:x.logs||[],
    remark:pick(x,'remark','note','admin_note')||''
  }
}

// Native Go Money is decimal(20,2), serialized as a decimal string.
// Use integer cents for exact payment summaries; never coerce absent amounts
// or sum across different currencies.
function financeCents(value){
  if(typeof value==='number'){
    if(!Number.isFinite(value)||!Number.isSafeInteger(Math.round(value*100)))return null
    const fixed=value.toFixed(2)
    if(Number(fixed)!==value)return null
    value=fixed
  }
  if(typeof value!=='string')return null
  const match=/^(-?)(\d{1,18})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if(!match)return null
  const cents=BigInt(match[2])*100n+BigInt((match[3]??'').padEnd(2,'0'))
  return match[1]==='-'?-cents:cents
}
function formatFinanceCents(cents){
  const absolute=cents<0n?-cents:cents
  return (cents<0n?'-':'')+String(absolute/100n)+'.'+String(absolute%100n).padStart(2,'0')
}
function financeCurrency(value){
  const x=typeof value==='string'?value.trim().toUpperCase():''
  return /^[A-Z][A-Z0-9]{2,7}$/.test(x)?x:null
}
function financeAmountField(x){
  for(const key of ['amount','pay_amount','total_amount'])if(Object.hasOwn(x,key))return x[key]
}
export function summarizeFinancePage(items){
  const totals=new Map()
  const unavailable={todayIncome:null,totalIncome:null,totalIncomeCurrency:null,totalIncomeByCurrency:null,refundAmount:null}
  for(const item of items){
    const cents=financeCents(item?.amount)
    const currency=financeCurrency(item?.currency)
    if(cents===null||currency===null)return unavailable
    totals.set(currency,(totals.get(currency)??0n)+cents)
  }
  const groups=[...totals].sort(([a],[b])=>a.localeCompare(b)).map(([currency,cents])=>({currency,amount:formatFinanceCents(cents)}))
  return {...unavailable,totalIncomeByCurrency:groups,
    totalIncome:groups.length===0?'0.00':groups.length===1?groups[0].amount:null,
    totalIncomeCurrency:groups.length===1?groups[0].currency:null}
}
export function normalizeFinanceItem(x={}){
  const cents=financeCents(financeAmountField(x))
  const ok=['success','paid','completed'].includes(String(pick(x,'status','payment_status')).toLowerCase())
  return {
    id:pick(x,'id','ID'),
    orderNo:pick(x,'order_no','order_sn','trade_no')||x.order?.order_no||'',
    type:'payment',
    typeText:'支付',
    amount:cents===null?null:formatFinanceCents(cents),
    currency:financeCurrency(x.currency),
    channel:pick(x,'channel_name','channel','payment_method')||x.channel?.name||'',
    status:ok?'success':String(x.status||'pending'),
    statusText:ok?'成功':(x.status||'处理中'),
    createdAt:time(pick(x,'created_at','create_time','createdAt'))
  }
}

// Dashboard metrics distinguish unavailable data from real zero; JS Number()
// otherwise coerces false, arrays and whitespace to zero.
function dashboardMetric(value,count=false){
  if(typeof value!=='number' && !(typeof value==='string'&&/^-?\d+(?:\.\d+)?$/.test(value.trim())))return null
  const n=Number(value)
  if(!Number.isFinite(n)||count&&(!Number.isSafeInteger(n)||n<0))return null
  return n
}
export function normalizeDashboard(raw={}){
  const d=unwrap(raw)
  if(!d||typeof d!=='object'||Array.isArray(d))throw Object.assign(Error('Dujiao Admin 经营概览响应格式异常'),{status:502})
  const recent=d.recent_orders??[]
  if(!Array.isArray(recent)||recent.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw Object.assign(Error('Dujiao Admin 最近订单响应格式异常'),{status:502})
  return {
    todayPaidAmount:dashboardMetric(pick(d,'today_revenue','today_paid_amount')),
    todayOrders:dashboardMetric(pick(d,'today_orders'),true),
    todayVisitors:null,
    pendingPayment:dashboardMetric(pick(d,'pending_orders','pending_payment_orders'),true),
    pendingDelivery:dashboardMetric(pick(d,'processing_orders','pending_delivery'),true),
    afterSale:dashboardMetric(pick(d,'after_sale','refund_orders'),true),
    lowStock:dashboardMetric(pick(d,'low_stock_products'),true),
    recentOrders:recent.map(normalizeOrder),
    updatedAt:new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
  }
}

export function safeSettings(raw={}){
  const d=unwrap(raw)||{}
  const vals=Array.isArray(d)?Object.fromEntries(d.map(x=>[x.key,x.value])):d
  return {
    siteName:vals.site_name||vals.siteName||'Dujiao-Next',
    siteLogo:vals.site_logo||vals.logo||'',
    customerService:vals.customer_service||vals.customer_service_url||'',
    paymentConfigured:booleanOrNull(vals.payment_configured)===true,
    fulfillmentConfigured:booleanOrNull(vals.fulfillment_configured)===true
  }
}
