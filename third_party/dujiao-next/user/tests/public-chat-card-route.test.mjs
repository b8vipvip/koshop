import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {publicChatOrderRoute,publicChatProductRoute} from '../src/utils/publicChatCardRoute.mjs'
const origin='https://shop.cn12.vip'
test('native order card resolves actual order-number route for registered and guest',()=>{
  const card={orderId:'23',orderNo:'KS20261224-001'}
  assert.deepEqual(publicChatOrderRoute(card,true),{name:'order-detail',params:{order_no:card.orderNo}})
  assert.deepEqual(publicChatOrderRoute(card,false),{name:'guest-order-detail',params:{order_no:card.orderNo}})
  for(const invalid of [{orderId:'23'},{orderNo:''},{orderNo:'../other'},{orderNo:'a/b'},{orderNo:'..'}]){
    assert.equal(publicChatOrderRoute(invalid,true),null)
  }
  const router=readFileSync(new URL('../src/router/index.ts',import.meta.url),'utf8')
  assert.match(router,/path: '\/orders\/:order_no',\s*name: 'order-detail'/)
  assert.match(router,/path: '\/guest\/orders\/:order_no',\s*name: 'guest-order-detail'/)
})
test('product cards only navigate to valid storefront product slug',()=>{
  for(const value of ['/products/native-slug','https://shop.cn12.vip/products/native-slug','https://www.shop.cn12.vip/products/native-slug']){
    assert.deepEqual(publicChatProductRoute(value,origin),{name:'product-detail',params:{slug:'native-slug'}})
  }
  assert.deepEqual(publicChatProductRoute('/products/%E5%95%86%E5%93%81',origin),{name:'product-detail',params:{slug:'商品'}})
  for(const invalid of ['','/products/','/orders/a','/products/a/b','/products/%2F','/products/%2e%2e','//external.invalid/products/x','https://external.invalid/products/x','https://user:pass@shop.cn12.vip/products/x','javascript:fixture','/\\external.invalid/products/x']){
    assert.equal(publicChatProductRoute(invalid,origin),null)
  }
})
test('overlay handlers use route helper and do not assign stored URL directly',()=>{
  const source=readFileSync(new URL('../src/components/CustomerChatOverlay.vue',import.meta.url),'utf8')
  const handlers=source.split('\n').filter(line=>line.startsWith('function openCard(')||line.startsWith('function openOrder(')).join('\n')
  assert.ok(handlers.includes('function openCard(')&&handlers.includes('function openOrder('))
  const routes=[],auth={isAuthenticated:true},location={origin,href:'unchanged'}
  const router={push:value=>routes.push(value)}
  const get=new Function('publicChatProductRoute','publicChatOrderRoute','router','auth','location','close',
    handlers.replace('(url:string)','(url)').replace('(card:any)','(card)')+';return {openCard,openOrder}')
  const {openCard,openOrder}=get(publicChatProductRoute,publicChatOrderRoute,router,auth,location,()=>{})
  openOrder({orderId:'42',orderNo:'KS-42'})
  auth.isAuthenticated=false
  openOrder({orderId:'42',orderNo:'KS-42'})
  openCard('/products/native-slug')
  openCard('https://external.invalid/products/x')
  assert.equal(location.href,'unchanged')
  assert.deepEqual(routes,[{name:'order-detail',params:{order_no:'KS-42'}},{name:'guest-order-detail',params:{order_no:'KS-42'}},{name:'product-detail',params:{slug:'native-slug'}}])
})
