import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}}
const response=data=>({data:{data}})
const sku=(id,code='S')=>({id,sku_code:code,is_active:true,manual_stock_total:6,manual_stock_locked:0,manual_stock_sold:0,auto_stock_available:6,upstream_stock:6})
const product=(id,skus)=>({id,skus,fulfillment_type:'auto'})
const line=(productId=1,skuId=11,slug='fixture')=>({productId,skuId,slug,skuCode:'S',quantity:1,skuStockSnapshotAt:'old'})
function fixture(detail){
  const source=readFileSync(new URL('../src/utils/cartStock.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export const /gm,'const ')
  const api={detail}
  const fn=new Function('productAPI','normalizeSkuId',stripTypeScriptTypes(source)+'\nreturn refreshCartStockSnapshots')(api,value=>Math.trunc(Number(value)||0))
  const patches=[]
  const store={items:[line()],patchItem:(id,skuId,patch)=>{patches.push({id,skuId,patch});const target=store.items.find(item=>item.productId===id&&item.skuId===skuId);if(target)Object.assign(target,patch)}}
  return {fn,store,patches}
}

test('wrong product or missing explicitly selected SKU must not substitute stock metadata',async()=>{
  for(const data of [product(2,[sku(11)]),product(1,[sku(22)]),product(1,[{...sku(11),is_active:'false'}])]){
    const f=fixture(async()=>response(data))
    await f.fn(f.store)
    assert.deepEqual(f.patches,[])
  }
})

test('cart line deleted/re-added or changed during stock request rejects old patch',async()=>{
  for(const replace of [true,false]){
    const a=deferred(),f=fixture(()=>a.promise)
    const pending=f.fn(f.store)
    if(replace)f.store.items=[line()]
    else f.store.items[0].slug='changed'
    a.resolve(response(product(1,[sku(11)])))
    await pending
    assert.deepEqual(f.patches,[])
  }
})

test('latest stock refresh owns result and older completion does not override it',async()=>{
  const a=deferred(),b=deferred()
  let count=0
  const f=fixture(()=>++count===1?a.promise:b.promise)
  const old=f.fn(f.store),fresh=f.fn(f.store)
  b.resolve(response(product(1,[{...sku(11),auto_stock_available:9}])))
  await fresh
  a.resolve(response(product(1,[{...sku(11),auto_stock_available:1}])))
  await old
  assert.equal(f.patches.length,1)
  assert.equal(f.store.items[0].skuAutoStockAvailable,9)
})

test('exact active product/SKU and genuine legacy single selection still refresh',async()=>{
  const f=fixture(async()=>response(product(1,[sku(11)])))
  await f.fn(f.store)
  assert.equal(f.patches.length,1)
  assert.equal(f.patches[0].skuId,11)
  const legacy=fixture(async()=>response(product(1,[sku(11)])))
  legacy.store.items=[{...line(1,0),skuCode:''}]
  await legacy.fn(legacy.store)
  assert.equal(legacy.patches.length,1)
  assert.equal(legacy.patches[0].skuId,0)
})

test('legacy code-only multi-SKU line must not claim stock for a variant omitted from order payload',async()=>{
  const f=fixture(async()=>response(product(1,[sku(11,'S'),sku(12,'T')])))
  f.store.items=[line(1,0)]
  await f.fn(f.store)
  assert.deepEqual(f.patches,[])
})

test('failure persisting one refreshed line does not starve the next line',async()=>{
  const f=fixture(async slug=>response(slug==='first'?product(1,[sku(11)]):product(2,[sku(22)])))
  f.store.items=[line(1,11,'first'),line(2,22,'second')]
  const original=f.store.patchItem
  f.store.patchItem=(id,skuId,patch)=>{if(id===1)throw Error('synthetic write failure');original(id,skuId,patch)}
  await f.fn(f.store)
  assert.equal(f.patches.length,1)
  assert.equal(f.patches[0].id,2)
})
