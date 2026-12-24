import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import * as policy from '../server/chat-card-policy.mjs'
import { listOf, normalizeVerifiedSellerPage } from '../server/dujiao-adapter.mjs'
import { sellerOrderPickerItem } from '../server/seller-order-card.mjs'

const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
const start=source.indexOf("if(a==='context'||a==='orders'){")
const end=source.indexOf("if(a==='send-status')",start)
assert.ok(start>=0&&end>start)
const route=Object.getPrototypeOf(async function(){}).constructor(
  'a','req','id','sellerSession','isCurrentSellerSession','getChatContext','verifiedOrderScope',
  'sameVerifiedOrderScope','dujiao','paths','listOf','filterOwnedOrders','sellerOrderPickerItem','json','res',
  'URLSearchParams','u','normalizeVerifiedSellerPage',source.slice(start,end))
const user=id=>({koshop_user_id:id,koshop_identity_verified:1})
const orders=[{id:9,user_id:42,order_no:'ORDER-9',items:[{title:'fixture'}],total_amount:'2.00',status:'paid',user:{id:42,email:'private-fixture'},guest_email:'private-fixture',payments:[{secret:'fixture'}],fulfillment:{payload:'secret-fixture'},logs:[{note:'internal'}],admin_note:'private-fixture'},
  {id:10,user_id:99,order_no:'ORDER-10',items:[{title:'other'}],total_amount:'3.00',status:'paid'}]

async function run(before,after,{revokeAt=0,action='orders',failAt=0,page=null,pagedRows=[],total=0,pageSize=30}={}){
  let calls=0,lookups=0,current=true
  const req={method:'GET'},session={}
  const get=async()=>{
    calls++
    if(calls===failAt)throw Object.assign(Error('conversation permission changed'),{status:404})
    if(calls===revokeAt)current=false
    return calls===1?before:after
  }
  const dujiao=async(_req,_path,{query})=>{
    lookups++
    assert.equal(query.get('user_id'),before.koshop_user_id?String(before.koshop_user_id):null)
    if(page!==null){assert.equal(query.get('page'),String(page));assert.equal(query.get('page_size'),'30');return {status_code:0,data:pagedRows,pagination:{page:Number(page),page_size:pageSize,total}}}
    return orders
  }
  const result=await route(action,req,'1',session,found=>found===session&&current,get,
    policy.verifiedOrderScope,policy.sameVerifiedOrderScope,dujiao,{orders:'/orders'},listOf,
    policy.filterOwnedOrders,sellerOrderPickerItem,(_res,status,data)=>({status,...data}),{},URLSearchParams,new URL('https://fixture.invalid/orders'+(page===null?'':'?page='+encodeURIComponent(page))),normalizeVerifiedSellerPage)
  return {result,calls,lookups}
}
test('order read revalidates registered identity after upstream response; no stale buyer rows',async()=>{
  const stable=await run(user('42'),user(42))
  assert.equal(stable.calls,2)
  assert.equal(stable.lookups,1)
  assert.equal(stable.result.status,200)
  assert.deepEqual(stable.result.items.map(row=>String(row.id)),['9'])
  assert.deepEqual(Object.keys(stable.result.items[0]).sort(),['amount','createdAt','id','orderNo','productTitle','statusText'])
  assert.ok(!JSON.stringify(stable.result.items).includes('private-fixture'))
  assert.ok(!JSON.stringify(stable.result.items).includes('secret-fixture'))
  for(const after of [user('99'),{koshop_user_id:'42',koshop_identity_verified:0},{koshop_guest_order_ids:['ORDER-9']}]){
    const x=await run(user('42'),after)
    assert.equal(x.result.status,403)
    assert.equal(x.result.items,undefined)
  }
})
test('guest proof must remain the same canonical set after lookup',async()=>{
  const before={koshop_guest_order_ids:['ORDER-9','ORDER-10']}
  const same=await run(before,{koshop_guest_order_ids:['ORDER-10','ORDER-9','ORDER-9']})
  assert.equal(same.result.status,200)
  assert.equal(same.result.items.length,2)
  for(const after of [{koshop_guest_order_ids:['ORDER-9']},{koshop_guest_order_ids:['ORDER-9','ORDER-10','ORDER-11']},user('42')]){
    const x=await run(before,after)
    assert.equal(x.result.status,403)
    assert.equal(x.result.items,undefined)
  }
})
test('transfer or revoked session denies delayed order response; no upstream read for invalid identity',async()=>{
  await assert.rejects(run(user('42'),user('42'),{failAt:2}),error=>error.status===404)
  for(const revokeAt of [1,2]){
    const x=await run(user('42'),user('42'),{revokeAt})
    assert.equal(x.result.status,401)
    assert.equal(x.result.items,undefined)
    assert.equal(x.lookups,revokeAt===1?0:1)
  }
  const ctx=await run(user('42'),user('42'),{revokeAt:1,action:'context'})
  assert.equal(ctx.result.status,401)
  assert.equal(ctx.result.context,undefined)
  const empty=await run({}, {})
  assert.equal(empty.result.status,200)
  assert.deepEqual(empty.result.items,[])
  assert.equal(empty.lookups,0)
  const invalid=await run({koshop_user_id:'42'},user('42'))
  assert.equal(invalid.result.status,403)
  assert.equal(invalid.lookups,0)
})


test('explicit seller order pages preserve raw navigation after ownership filtering',async()=>{
 const foreign=Array.from({length:30},(_,i)=>({id:100+i,user_id:99,order_no:'foreign-'+i}))
 const first=await run(user('42'),user('42'),{page:1,pagedRows:foreign,total:31})
 assert.deepEqual(first.result,{status:200,ok:true,items:[],page:1,nextPage:2})
 const second=await run(user('42'),user('42'),{page:2,pagedRows:[orders[0]],total:31})
 assert.equal(second.result.status,200)
 assert.equal(second.result.nextPage,null)
 assert.deepEqual(second.result.items.map(x=>x.id),['9'])
 assert.equal(second.calls,2)
 const malformed=await run(user('42'),user('42'),{page:1,pagedRows:foreign.slice(0,29),total:31})
 assert.equal(malformed.result.status,502)
 for(const page of ['01','1e3','1\n','10001']){
    const denied=await run(user('42'),user('42'),{page})
    assert.equal(denied.result.status,422)
    assert.equal(denied.lookups,0)
 }
 const denied=await run(user('42'),user('43'),{page:1,pagedRows:foreign,total:31})
 assert.equal(denied.result.status,403)
 assert.equal(denied.result.nextPage,undefined)
 const noProof=await run({}, {},{page:1})
 assert.deepEqual(noProof.result,{status:200,ok:true,items:[],page:1,nextPage:null})
 assert.equal(noProof.lookups,0)
})
