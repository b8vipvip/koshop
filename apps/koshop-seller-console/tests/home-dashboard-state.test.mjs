import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { compile } from '@vue/compiler-dom'
import { renderToString } from '@vue/server-renderer'
import * as Vue from 'vue'

const raw = readFileSync(new URL('../src/pages/HomePage.vue', import.meta.url),'utf8')
const template = raw.slice(raw.indexOf('<template>') + 10, raw.indexOf('</template>'))
const source = raw.slice(raw.indexOf('const d='), raw.indexOf('</script>'))
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
const render = new Function('Vue', compile(template, { mode: 'function' }).code)(Vue)

function fixture() {
  const pending = []
  let initial,dispose
  const icon = { render: () => null }
  const fetch = (url, options) => new Promise(resolve => pending.push({ url, options, respond: (ok, data, body) => resolve({
    ok, json: async () => body??(ok ? { ok, data } : { ok, message: '模拟仪表盘不可用' }),
  }) }))
  const view = new Function('ref', 'onMounted', 'onBeforeUnmount', 'Package', 'ClipboardList', 'Wallet', 'MessageCircle', 'Settings', 'fetch',
    outputText + '\nreturn {d,error,entries,load,formatMetric,loading:typeof loading==="undefined"?undefined:loading,hasData:typeof hasData==="undefined"?undefined:hasData};')(
    Vue.ref, fn => { initial = fn }, fn=>{dispose=fn}, icon, icon, icon, icon, icon, fetch,
  )
  const html = () => renderToString(Vue.createSSRApp({
    render: () => render(Vue.proxyRefs({ ...view, navigate() {} }), []),
  }))
  return { ...view, html, start: () => initial(), dispose:()=>dispose?.(), pending }
}

test('pending and initially unavailable data never render success metric tiles', async () => {
  const f = fixture()
  const done = f.start()
  assert.equal(f.pending[0].url, '/api/koshop-seller/dashboard')
  let html = await f.html()
  assert.match(html, /加载中/)
  assert.doesNotMatch(html, /class="(?:core|todos)"/)
  f.pending[0].respond(false)
  await done
  html = await f.html()
  assert.match(html, /模拟仪表盘不可用/)
  assert.match(html, /重试/)
  assert.doesNotMatch(html, /class="(?:core|todos)"/)
})

test('real zeros display and a later refresh error retains the last successful data', async () => {
  const f = fixture()
  const done = f.start()
  f.pending[0].respond(true, { todayOrders: 0, todayPaidAmount: 0, pendingDelivery: 3 })
  await done
  let html = await f.html()
  assert.match(html, /今日订单<\/span><b>0<\/b>/)
  assert.match(html, /<b>3<\/b><span>待发货/)
  const refresh = f.load()
  f.pending[1].respond(false)
  await refresh
  html = await f.html()
  assert.match(html, /模拟仪表盘不可用/)
  assert.match(html, /今日订单<\/span><b>0<\/b>/)
  assert.match(html, /<b>3<\/b><span>待发货/)
})

test('missing dashboard metrics render as unavailable while actual zero remains zero', async () => {
  const f = fixture()
  const done = f.start()
  f.pending[0].respond(true, { todayOrders: 0, pendingDelivery: 3 })
  await done
  const html = await f.html()
  assert.ok(html.includes('今日订单</span><b>0</b>'))
  assert.ok(html.includes('今日支付金额</span><b>—</b>'))
  assert.ok(html.includes('<b>—</b><span>访客</span>'))
})

test('out-of-order dashboard refreshes cannot overwrite the newer result or its loading state',async()=>{
 for(const oldSuccess of [false,true]){
  const view=fixture()
  const old=view.start()
  const latest=view.load()
  view.pending[1].respond(true,{todayOrders:8})
  await latest
  view.pending[0].respond(oldSuccess,{todayOrders:1})
  await old
  assert.equal(view.d.value.todayOrders,8)
  assert.equal(view.error.value,'')
  assert.equal(view.loading.value,false)
  assert.equal(view.pending[0].options?.signal?.aborted,true)
 }
})
test('malformed dashboard success does not expose fake metrics or replace validated data',async()=>{
 for(const body of [{ok:'true',data:{}},{ok:true,data:[]},{ok:true,data:null},{data:{todayOrders:9}}]){
  const view=fixture(),first=view.start()
  view.pending[0].respond(true,{todayOrders:6})
  await first
  const refresh=view.load()
  view.pending[1].respond(true,undefined,body)
  await refresh
  assert.equal(view.d.value.todayOrders,6)
  assert.ok(view.error.value)
 }
 const view=fixture(),first=view.start()
 view.pending[0].respond(true,{todayOrders:false,todayPaidAmount:[],pendingDelivery:0})
 await first
 const html=await view.html()
 assert.match(html,/今日支付金额<\/span><b>—<\/b>/)
 assert.match(html,/今日订单<\/span><b>—<\/b>/)
 assert.match(html,/<b>0<\/b><span>待发货/)
})
test('unmount invalidates and aborts the outstanding dashboard read',async()=>{
 const view=fixture(),first=view.start()
 view.dispose()
 view.pending[0].respond(true,{todayOrders:9})
 await first
 assert.equal(view.hasData.value,false)
 assert.equal(view.pending[0].options?.signal?.aborted,true)
})
