import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildVerifiedSellerOrderCard, sellerOrderLookupId, sellerOrderPickerItem } from '../server/seller-order-card.mjs'
import { buildVerifiedSellerCatalogCard, sellerCatalogId, sellerProductPickerItem } from '../server/seller-product-card.mjs'
import { buildVerifiedProductCard, buildVerifiedOrderCard, findOwnedOrder, verifiedOrderScope } from '../server/chat-card-policy.mjs'
import { normalizeProduct, normalizeOrder, verifiedSellerDetail, listOf, normalizeVerifiedSellerPage } from '../server/dujiao-adapter.mjs'

test('seller card endpoint verifies the target chat buyer and fetches server catalog records', () => {
  const server = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes("if(a==='cards')"))
  assert.equal((server.match(/verifiedOrderScope\(ctx\)/g) || []).length, 2)
  assert.ok(server.includes("const rows=listOf(raw)"))
  assert.ok(server.includes("filterOwnedOrders(rows,uid,guests)"))
  assert.ok(server.includes("findOwnedOrder([detail],orderId,userId,guestOrderIds)"))
  assert.ok(server.includes("paths.orderDetail.replace(\':id\',encodeURIComponent(orderId))"))
  assert.ok(server.includes("buildVerifiedSellerOrderCard({...input,orderId},order)"))
  assert.ok(server.includes("paths.productDetail.replace(':id',encodeURIComponent(productId))"))
  assert.ok(server.includes("const productId=sellerCatalogId(input.productId)"))
  assert.ok(server.includes("buildVerifiedSellerCatalogCard(input,unwrap(raw))"))
})

test('seller catalog card uses explicit active state, real localized title, price and exact ID', () => {
  const raw={id:9,is_active:true,title:{'zh-CN':'真实商品'},price_amount:'88.50',slug:'native-product',images:['/uploads/a.png']}
  const result=buildVerifiedSellerCatalogCard({productId:'9',title:'forged',price:'0.00'},raw)
  assert.equal(result.title,'真实商品')
  assert.equal(result.price,'88.50')
  assert.equal(result.cover,'/uploads/a.png?v=9')
  assert.equal(result.url,'/products/native-product')
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,slug:null}).url,'')
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,slug:'../other'}).url,'')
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

test('actual order card route binds server-derived registered and guest proof, never client proof',async()=>{
  const server=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
  const start=server.indexOf("if(input.koshopType==='order_card'){")
  const end=server.indexOf("else{const productId=",start)
  assert.ok(start>=0&&end>start)
  const route=Object.getPrototypeOf(async function(){}).constructor('input','req','id','getChatContext','verifiedOrderScope','dujiao','paths','findOwnedOrder','listOf','buildVerifiedOrderCard','normalizeOrder','buildVerifiedSellerOrderCard','sellerOrderLookupId','verifiedSellerDetail','json','res','URLSearchParams','let card; '+server.slice(start,end)+';return card')
  const order={id:9,user_id:42,order_no:'ORDER-9',items:[{title:'fixture'}],total_amount:'2.00',status:'paid'}
  // The exact card route is executed with isolated, synthetic upstream responses.
  const run=(ctx,input={koshopType:'order_card',orderId:'9',koshopOrderAuthorization:{kind:'registered',userId:'999'}},rawOrder=order)=>route(input,{},'1',async()=>ctx,verifiedOrderScope,async(_req,path)=>{
    assert.equal(path,'/orders/'+String(input.orderId),'only selected order detail may be fetched, never first page of broad list')
    if(rawOrder instanceof Error)throw rawOrder
    return {status_code:0,data:rawOrder}
  },{orderDetail:'/orders/:id'},findOwnedOrder,x=>x,buildVerifiedOrderCard,normalizeOrder,buildVerifiedSellerOrderCard,sellerOrderLookupId,verifiedSellerDetail,(_res,status,data)=>({status,...data}),{},URLSearchParams)
  const registered=await run({koshop_user_id:'42',koshop_identity_verified:'1'})
  assert.deepEqual(registered.koshopOrderAuthorization,{kind:'registered',userId:'42'})
  const guest=await run({koshop_guest_order_ids:['ORDER-9']})
  assert.deepEqual(guest.koshopOrderAuthorization,{kind:'guest',proof:'ORDER-9'})
  assert.equal((await run({koshop_user_id:'99',koshop_identity_verified:'1'})).status,403)
  assert.equal((await run({koshop_guest_order_ids:['foreign']})).status,403)
  for(const invalid of [
    {...order,total_amount:undefined},{...order,total_amount:null,amount:'2.00'},
    {...order,total_amount:false},{...order,total_amount:[]},{...order,total_amount:'not money'},
    {...order,total_amount:'2.001'},{...order,status:undefined},{...order,status:false},
    {...order,items:[{title:{'zh-CN':true}}]},{...order,order_no:null}
  ]){
    const result=await run({koshop_user_id:'42',koshop_identity_verified:1},undefined,invalid)
    assert.equal(result.status,422,'Unreliable order cannot produce a customer-visible card')
  }
  for(const invalid of [true,[9],1.5,'01','1e3','9\n','../9','18446744073709551616',9007199254740992]){
    assert.equal(sellerOrderLookupId(invalid),'')
    assert.equal((await run({koshop_user_id:'42',koshop_identity_verified:1},{koshopType:'order_card',orderId:invalid})).status,422)
  }
  const older=await run({koshop_user_id:'42',koshop_identity_verified:1},{koshopType:'order_card',orderId:'9999'},{...order,id:9999})
  assert.equal(older.orderId,'9999','selected order outside a paginated list can be verified by detail')
  assert.equal((await run({koshop_user_id:'42',koshop_identity_verified:1},undefined,Object.assign(Error('not found'),{status:404}))).status,403)
  await assert.rejects(run({koshop_user_id:'42',koshop_identity_verified:1},undefined,{...order,id:10}),e=>e.status===502)
  for(const amount of ['0','000.00','2.1','999999999999999999.99']){
    const card=await run({koshop_user_id:'42',koshop_identity_verified:1},undefined,{...order,total_amount:amount})
    assert.equal(card.amount,({0:'0.00','000.00':'0.00','2.1':'2.10','999999999999999999.99':'999999999999999999.99'})[amount])
  }
})

test('seller product card retains native decimal(20,2) price and rejects ambiguous money', () => {
  const raw={id:9,is_active:true,title:'fixture',price_amount:'0.00'}
  for(const [amount,expected] of [['999999999999999999.99','999999999999999999.99'],['90071992547409.91','90071992547409.91'],['00012.5','12.50'],[12.5,'12.50'],[0,'0.00']]){
    assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,price_amount:amount})?.price,expected)
  }
  assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,price_amount:null,price:'1.00'}),null)
  for(const price of ['1e309','1e2','3.141','1000000000000000000.00','\u002d0.01',true,NaN,Infinity,1e13,1.234]){
    assert.equal(buildVerifiedSellerCatalogCard({productId:'9'},{...raw,price_amount:price}),null)
  }
})


test('conversation picker returns only verified sendable card fields, not internal catalog/order details',()=>{
 const product={id:9,is_active:true,title:'fixture',price_amount:'2.00',slug:'fixture',cost_price:'internal-fixture',skus:[{secret:'internal'}],description:'internal-fixture',fulfillment_type:'private'}
 const p=sellerProductPickerItem(product)
 assert.deepEqual(Object.keys(p).sort(),['cover','id','price','title','url'])
 assert.equal(p.price,'2.00')
 assert.equal(sellerProductPickerItem({...product,is_active:false}),null)
 assert.equal(sellerProductPickerItem({...product,price_amount:null}),null)
 const order={id:9,user_id:42,order_no:'ORDER-9',items:[{title:'fixture',cost_price:'private'}],total_amount:'2.00',status:'paid',user:{email:'private'},fulfillment:{payload:'private'},logs:[{payload:'private'}],payments:[{secret:'private'}]}
 const o=sellerOrderPickerItem(order)
 assert.deepEqual(Object.keys(o).sort(),['amount','createdAt','id','orderNo','productTitle','statusText'])
 assert.equal(o.amount,'2.00')
 assert.equal(sellerOrderPickerItem({...order,total_amount:null}),null)
 assert.equal(sellerOrderPickerItem({...order,id:9007199254740992}),null)
 assert.ok(!JSON.stringify([p,o]).includes('private'))
 assert.ok(!JSON.stringify([p,o]).includes('internal'))
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 assert.ok(source.includes("items:rows.map(sellerProductPickerItem).filter(Boolean)"))
 assert.ok(source.includes("filterOwnedOrders(rows,uid,guests).map(sellerOrderPickerItem).filter(Boolean)"))
})


test('seller product picker native raw page is bounded and keyword retained even when all cards are inactive',async()=>{
 const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
 const start=source.indexOf("if(a==='products'&&req.method==='GET')"),end=source.indexOf("if(a==='conversation')",start)
 const route=Object.getPrototypeOf(async function(){}).constructor('a','req','u','dujiao','paths','query','listOf','normalizeVerifiedSellerPage','sellerProductPickerItem','json','res',source.slice(start,end))
 const inactive=Array.from({length:30},(_,i)=>({id:i+1,is_active:false,title:'fixture',price_amount:'1.00'}))
 const active={id:31,is_active:true,title:'fixture',price_amount:'1.00'}
 const run=(requested,raw)=>{
   const u=new URL('https://fixture.invalid/products?keyword=fixture'+(requested===null?'':'&page='+encodeURIComponent(requested)))
   return route('products',{method:'GET'},u,async(_r,_path,{query:params})=>{
     assert.equal(params.get('keyword'),'fixture')
     if(requested!==null){assert.equal(params.get('page'),String(requested));assert.equal(params.get('page_size'),'30')}
     return raw
   },{products:'/products'},x=>new URLSearchParams(x.search),listOf,normalizeVerifiedSellerPage,sellerProductPickerItem,(_res,status,data)=>({status,...data}),{})
 }
 const page1=await run(1,{data:inactive,pagination:{page:1,page_size:30,total:31}})
 assert.deepEqual(page1,{status:200,ok:true,items:[],page:1,nextPage:2})
 const page2=await run(2,{data:[active],pagination:{page:2,page_size:30,total:31}})
 assert.equal(page2.nextPage,null)
 assert.deepEqual(page2.items.map(x=>x.id),['31'])
 assert.equal((await run(1,{data:inactive.slice(0,29),pagination:{page:1,page_size:30,total:31}})).status,502)
 for(const invalid of ['01','1e3','1\n','10001'])assert.equal((await run(invalid,{})).status,422)
 const legacy=await run(null,{data:[active]})
 assert.equal(legacy.items.length,1);assert.equal(legacy.page,undefined)
})
