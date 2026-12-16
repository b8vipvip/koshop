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
  let initial
  const icon = { render: () => null }
  const fetch = url => new Promise(resolve => pending.push({ url, respond: (ok, data) => resolve({
    ok, json: async () => ok ? { ok, data } : { ok, message: '模拟仪表盘不可用' },
  }) }))
  const view = new Function('ref', 'onMounted', 'Package', 'ClipboardList', 'Wallet', 'MessageCircle', 'Settings', 'fetch',
    outputText + '\nreturn {d,error,entries,load,formatMetric,loading:typeof loading==="undefined"?undefined:loading,hasData:typeof hasData==="undefined"?undefined:hasData};')(
    Vue.ref, fn => { initial = fn }, icon, icon, icon, icon, icon, fetch,
  )
  const html = () => renderToString(Vue.createSSRApp({
    render: () => render(Vue.proxyRefs({ ...view, navigate() {} }), []),
  }))
  return { ...view, html, start: () => initial(), pending }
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
