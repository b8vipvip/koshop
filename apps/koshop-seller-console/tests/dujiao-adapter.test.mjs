import assert from 'node:assert/strict'
import test from 'node:test'
import * as adapter from '../server/dujiao-adapter.mjs'
const { normalizeDashboard, normalizePagination, normalizeProduct, safeSettings, listOf, normalizeVerifiedSellerPage, normalizeFinanceItem, summarizeFinancePage }=adapter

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
  assert.equal(normalizeProduct({ id: 4, manual_stock_total: 'bad', auto_stock_available: 'bad' }).stock, null)
})

test('settings flags do not treat string zero or false as configured', () => {
  const settings = safeSettings({ payment_configured: '0', fulfillment_configured: 'false' })
  assert.equal(settings.paymentConfigured, false)
  assert.equal(settings.fulfillmentConfigured, false)
})

test('product status normalization recognizes numeric and case-insensitive inactive states', () => {
  assert.equal(normalizeProduct({ id: 10, status: 0 }).status, 'off_sale')
  assert.equal(normalizeProduct({ id: 11, status: 'OFF_SALE' }).status, 'off_sale')
  assert.equal(normalizeProduct({ id: 12, status: 'inactive' }).status, 'off_sale')
  assert.equal(normalizeProduct({ id: 13, status: '下架' }).status, 'off_sale')
  assert.equal(normalizeProduct({ id: 14, status: 'ON_SALE' }).status, 'on_sale')
})

test('pagination accepts common upstream field names and rejects invalid bounds', () => {
  assert.deepEqual(normalizePagination({
    current_page: '3', per_page: '10', total_count: '25',
  }), { page: 3, pageSize: 10, total: 25 })

  assert.deepEqual(normalizePagination({
    page: 0, page_size: -10, total: -1,
  }, { page: 2, pageSize: 20 }), { page: 2, pageSize: 20, total: 0 })

  assert.deepEqual(normalizePagination({
    page: 1, page_size: 20, total: 0, total_count: 99,
  }), { page: 1, pageSize: 20, total: 0 })
})

test('product cover normalization accepts image URL strings and object-shaped images', () => {
  assert.equal(
    normalizeProduct({ id: 21, images: [{}, { url: '/uploads/product-a.jpg' }] }).cover,
    '/uploads/product-a.jpg?v=21',
  )
  assert.equal(
    normalizeProduct({ id: 22, cover: { path: '/uploads/product-b.webp' } }).cover,
    '/uploads/product-b.webp?v=22',
  )
  assert.equal(
    normalizeProduct({ id: 23, images: ['/uploads/product-c.png'] }).cover,
    '/uploads/product-c.png?v=23',
  )
})

test('Dujiao list contract distinguishes verified empty arrays from malformed/missing data',()=>{
  for(const valid of [[],{data:[]},{data:{items:[]}},{data:{list:[]}},{data:{records:[]}},{data:{data:{items:[]}}}]){
    assert.deepEqual(listOf(valid),[])
  }
  const row={id:1}
  assert.deepEqual(listOf({data:{items:[row]}}),[row])
  for(const invalid of [null,{}, {data:{unexpected:true}}, {data:{items:null,list:[]}},
    {data:{items:false}}, {data:{items:{}}}, {data:{items:[null]}}, {data:{items:[[1]]}}, {data:{items:[true]}}]){
    assert.throws(()=>listOf(invalid), error=>error.status===502&&/列表响应格式异常/.test(error.message))
  }
})

test('dashboard adapter does not convert malformed metrics into valid zero counts',()=>{
  for(const bad of [false,true,[],[0],{},' ','0x10','NaN',Infinity]){
    const data=normalizeDashboard({today_revenue:bad,today_orders:bad,low_stock_products:bad})
    assert.equal(data.todayPaidAmount,null)
    assert.equal(data.todayOrders,null)
    assert.equal(data.lowStock,null)
  }
  const data=normalizeDashboard({today_revenue:'12.50',today_orders:'0',pending_orders:'-1',processing_orders:'1.5',low_stock_products:9007199254740992,recent_orders:null})
  assert.equal(data.todayPaidAmount,12.5)
  assert.equal(data.todayOrders,0)
  assert.equal(data.pendingPayment,null)
  assert.equal(data.pendingDelivery,null)
  assert.equal(data.lowStock,null)
  assert.deepEqual(data.recentOrders,[])
  for(const bad of [[],true,{recent_orders:{}},{recent_orders:[null]}])assert.throws(()=>normalizeDashboard(bad),e=>e.status===502)
})

test('real Go PageResponse outer pagination is authoritative, including deep pages and true zero',()=>{
 const native={status_code:0,msg:'success',data:[{id:21}],pagination:{page:2,page_size:20,total:45,total_page:3}}
 assert.deepEqual(normalizeVerifiedSellerPage(native,listOf(native).length),{page:2,pageSize:20,total:45})
 const empty={status_code:0,data:[],pagination:{page:1,page_size:20,total:0,total_page:0}}
 assert.deepEqual(normalizeVerifiedSellerPage(empty,0),{page:1,pageSize:20,total:0})
 const legacy={data:{items:[{id:21}],pagination:{current_page:'2',per_page:'20',total_count:'25'}}}
 assert.deepEqual(normalizeVerifiedSellerPage(legacy,1),{page:2,pageSize:20,total:25})
 assert.deepEqual(normalizeVerifiedSellerPage({data:[],pagination:{page:5,page_size:20,total:5}},0),{page:5,pageSize:20,total:5})
})
test('malformed native pagination cannot fall back to false zero or unrelated nested metadata',()=>{
 for(const raw of [
  {data:[{id:1}]},
  {data:{items:[],pagination:{page:1,page_size:20,total:1}},pagination:null},
  {data:[{id:1}],pagination:{page:1,page_size:20,total:false}},
  {data:[{id:1}],pagination:{page:1,page_size:20,total:null,total_count:10}},
  {data:[{id:1}],pagination:{page:2,page_size:20,total:0}},
  {data:[{id:1}],pagination:{page:2,page_size:20,total:20}}
 ])assert.throws(()=>normalizeVerifiedSellerPage(raw,listOf(raw).length),e=>e.status===502)
})

test('native payment decimal values remain exact without pretending missing amounts are zero',()=>{
 const raw={id:1,amount:'999999999999999999.99',currency:'CNY'}
 assert.equal(normalizeFinanceItem(raw).amount,'999999999999999999.99')
 assert.equal(normalizeFinanceItem({id:2,amount:'0',currency:'usd'}).amount,'0.00')
 for(const amount of [null,false,[],{},undefined,' ','1.001','not money']){
  const item=normalizeFinanceItem({...raw,amount,pay_amount:'20.00'})
  assert.equal(item.amount,null)
  assert.equal(summarizeFinancePage([item]).totalIncome,null)
  assert.equal(summarizeFinancePage([item]).totalIncomeByCurrency,null)
 }
})
test('payment page totals use exact integer cents and do not mix currencies',()=>{
 const rows=[
  {id:1,amount:'999999999999999999.99',currency:'CNY'},
  {id:2,amount:'0.01',currency:'CNY'},
  {id:3,amount:'-0.01',currency:'USD'},
  {id:4,amount:'0.03',currency:'USD'},
  {id:5,amount:'1.00',currency:'USDT'}
 ].map(normalizeFinanceItem)
 const data=summarizeFinancePage(rows)
 assert.equal(data.totalIncome,null)
 assert.deepEqual(data.totalIncomeByCurrency,[{currency:'CNY',amount:'1000000000000000000.00'},{currency:'USD',amount:'0.02'},{currency:'USDT',amount:'1.00'}])
 assert.equal(summarizeFinancePage(rows.slice(0,2)).totalIncome,'1000000000000000000.00')
 assert.equal(summarizeFinancePage(rows.slice(0,2)).totalIncomeCurrency,'CNY')
 assert.equal(summarizeFinancePage([]).totalIncome,'0.00')
 assert.equal(summarizeFinancePage([normalizeFinanceItem({amount:'3.00'})]).totalIncome,null)
})

test('native manual stock is remaining inventory and active SKU totals exclude sold, locked and inactive stock',()=>{
 assert.equal(normalizeProduct({fulfillment_type:'manual',manual_stock_total:10,manual_stock_locked:3,manual_stock_sold:5}).stock,10)
 assert.equal(normalizeProduct({fulfillment_type:'manual',manual_stock_total:-1}).stock,-1)
 const skus=[{is_active:true,manual_stock_total:3,manual_stock_locked:8,manual_stock_sold:20},
  {is_active:true,manual_stock_total:4},{is_active:false,manual_stock_total:999}]
 assert.equal(normalizeProduct({fulfillment_type:'manual',manual_stock_total:100,skus}).stock,7)
 assert.equal(normalizeProduct({fulfillment_type:'manual',skus:[...skus,{is_active:true,manual_stock_total:-1}]}).stock,-1)
 assert.equal(normalizeProduct({fulfillment_type:'manual',skus:[{is_active:true,manual_stock_total:false}]}).stock,null)
 assert.equal(normalizeProduct({fulfillment_type:'auto',manual_stock_total:100,auto_stock_available:12}).stock,12)
 assert.equal(normalizeProduct({fulfillment_type:'auto',auto_stock_available:0}).stock,0)
 for(const value of [undefined,null,false,[],{},' ',1.5])assert.equal(normalizeProduct({fulfillment_type:'manual',manual_stock_total:value}).stock,null)
})
test('unknown product status and price are not advertised as active or free',()=>{
 for(const raw of [{},{is_active:2},{is_active:'invalid',status:'ON_SALE'},{status:'unknown'}]){
   const product=normalizeProduct(raw);assert.equal(product.status,'unknown');assert.equal(product.price,null)
 }
 assert.equal(normalizeProduct({status:'OFF_SALE',price_amount:'0.00'}).price,'0.00')
 assert.equal(normalizeProduct({price_amount:'999999999999999999.99'}).price,'999999999999999999.99')
 for(const value of [null,false,[],{},' ', '1.001'])assert.equal(normalizeProduct({price_amount:value,price:'2.00'}).price,null)
})

test('native order amount distinguishes planned payment, split payment and refund without rounding',()=>{
 const base={status:'paid',currency:'USD',total_amount:'12.50',wallet_paid_amount:'2.50',online_paid_amount:'10.00'}
 const order=adapter.normalizeOrder(base)
 assert.equal(order.amount,'12.50')
 assert.equal(order.payAmount,'12.50')
 assert.equal(order.currency,'USD')
 const pending=adapter.normalizeOrder({...base,status:'pending_payment',wallet_paid_amount:'0.00',online_paid_amount:'12.50'})
 assert.equal(pending.amount,'12.50')
 assert.equal(pending.payAmount,null,'native planned online amount is not money received')
 assert.equal(adapter.normalizeOrder({...base,status:'paid',total_amount:'999999999999999999.99',wallet_paid_amount:'0.01',online_paid_amount:'999999999999999999.98'}).payAmount,'999999999999999999.99')
 const wallet=adapter.normalizeOrder({...base,wallet_paid_amount:'12.50',online_paid_amount:'0.00'})
 assert.equal(wallet.payAmount,'12.50')
 const refunded=adapter.normalizeOrder({...base,status:'partially_refunded',refunded_amount:'3.00'})
 assert.equal(refunded.payAmount,'12.50')
 assert.equal(refunded.refundedAmount,'3.00')
 assert.equal(refunded.statusText,'部分退款')
 for(const x of [{wallet_paid_amount:null},{online_paid_amount:false},{online_paid_amount:'11.00'},{total_amount:null,amount:'12.50'},{total_amount:'12.501'}])assert.equal(adapter.normalizeOrder({...base,...x}).payAmount,null)
 for(const x of [undefined,null,{},false,'constructor','unknown'])assert.equal(adapter.normalizeOrder({status:x}).status,'unknown')
 assert.equal(adapter.normalizeOrder({total_amount:null,amount:'12.50'}).amount,null)
 assert.equal(adapter.normalizeOrder({total_amount:'0.00',wallet_paid_amount:'0.00',online_paid_amount:'0.00',status:'paid',currency:'CNY'}).payAmount,'0.00')
 assert.equal(adapter.normalizeOrder({status:'paid',paid_amount:'4.00'}).payAmount,'4.00')
 assert.equal(adapter.normalizeOrder({status:'paid',online_paid_amount:'4.00'}).payAmount,null)
 assert.equal(adapter.normalizeOrder({status:'fulfilling'}).statusText,'发货中')
 assert.equal(adapter.normalizeOrder({status:'partially_delivered'}).deliveryStatus,'partially_delivered')
})

test('mapped upstream stock uses native verified aggregate and preserves unlimited auto sentinel',()=>{
 const {normalizeProduct}=adapter
 // Go applyUpstreamDisplayTypes computes only active upstream mapping stock.
 // A stale local SKU without a mapping must not be included a second time.
 const manual={is_mapped:true,fulfillment_type:'manual',manual_stock_total:3,
  skus:[{is_active:true,manual_stock_total:3},{is_active:true,manual_stock_total:999}]}
 assert.equal(normalizeProduct(manual).stock,3)
 assert.equal(normalizeProduct({...manual,manual_stock_total:-1}).stock,-1)
 assert.equal(normalizeProduct({...manual,manual_stock_total:null}).stock,null)
 assert.equal(normalizeProduct({...manual,manual_stock_total:undefined}).stock,null)
 const auto={is_mapped:true,fulfillment_type:'auto',auto_stock_available:-1,manual_stock_total:999}
 assert.equal(normalizeProduct(auto).stock,-1)
 assert.equal(normalizeProduct({...auto,auto_stock_available:0}).stock,0)
 assert.equal(normalizeProduct({...auto,is_mapped:false}).stock,null)
 assert.equal(normalizeProduct({...auto,is_mapped:'invalid'}).stock,null)
 assert.equal(normalizeProduct({...auto,auto_stock_available:null,stock:20}).stock,null)
 assert.equal(normalizeProduct({...manual,is_mapped:false}).stock,1002)
})
