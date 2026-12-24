import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import * as adapter from '../server/dujiao-adapter.mjs'

const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
const start=source.indexOf("for(const type of['products','orders'])")
const end=source.indexOf("const sm=",start)
assert.ok(start>=0&&end>start)
const financeStart=source.indexOf("if(req.method==='GET'&&p==='/api/koshop-seller/finance')")
const financeEnd=source.indexOf("if(req.method==='GET'&&p==='/api/koshop-seller/settings')",financeStart)
assert.ok(financeStart>=0&&financeEnd>financeStart)
const route=Object.getPrototypeOf(async function(){}).constructor('req','res','p','u','dujiao','paths','query','unwrap','listOf','normalizeProduct','normalizeOrder','normalizePagination','normalizeVerifiedSellerPage','verifiedSellerDetail','normalizeFinanceItem','summarizeFinancePage','json',source.slice(start,end)+source.slice(financeStart,financeEnd))
function run(type,raw,id=''){
 const url=new URL('https://fixture.invalid/api/koshop-seller/'+type+(id?'/'+id:'')+'?page=2&pageSize=20')
 return route({method:'GET'},{},url.pathname,url,async()=>raw,{products:'/products',orders:'/orders',finance:'/payments',productDetail:'/products/:id',orderDetail:'/orders/:id'},()=>url.searchParams,adapter.unwrap,adapter.listOf,adapter.normalizeProduct,adapter.normalizeOrder,adapter.normalizePagination,adapter.normalizeVerifiedSellerPage,adapter.verifiedSellerDetail,adapter.normalizeFinanceItem,adapter.summarizeFinancePage,(_res,status,body)=>({status,...body}))
}
test('actual seller product, order and finance routes retain Go outer pagination',async()=>{
 for(const type of ['products','orders','finance']){
  const data=[{id:21,total_amount:'1.00',amount:'1.00',title:'fixture'}]
  const result=await run(type,{status_code:0,data,pagination:{page:2,page_size:20,total:45,total_page:3}})
  assert.equal(result.status,200)
  assert.deepEqual(result.pagination,{page:2,pageSize:20,total:45})
  assert.equal(result.items[0].id,21)
  await assert.rejects(run(type,{status_code:0,data}),e=>e.status===502)
 }
})

test('actual seller detail route refuses a mismatched or missing upstream record identity',async()=>{
 for(const type of ['products','orders']){
  const good=await run(type,{status_code:0,data:{id:9,title:'fixture'}},'9')
  assert.equal(good.data.id,9)
  for(const data of [{id:10},{id:null,ID:9},[],{}])await assert.rejects(run(type,{status_code:0,data},'9'),e=>e.status===502)
 }
})

test('actual finance route returns grouped exact payment amounts rather than summing unlike currencies',async()=>{
 const data=[{id:1,amount:'9007199254740992.01',currency:'CNY'},{id:2,amount:'0.09',currency:'CNY'},{id:3,amount:'1.00',currency:'USD'}]
 const result=await run('finance',{status_code:0,data,pagination:{page:1,page_size:20,total:3}})
 assert.equal(result.summary.totalIncome,null)
 assert.deepEqual(result.summary.totalIncomeByCurrency,[{currency:'CNY',amount:'9007199254740992.10'},{currency:'USD',amount:'1.00'}])
})
