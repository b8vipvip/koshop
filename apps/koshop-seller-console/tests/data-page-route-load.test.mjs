import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const raw = readFileSync(new URL('../src/pages/DataPage.vue', import.meta.url), 'utf8')
const source = raw.slice(raw.indexOf('const props='), raw.indexOf('</script>'))
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })

function fixture(kind='products') {
  const route = { value: { path: '/'+kind+'/a' } }
  const pending = []
  let unmount = () => {}
  const fetch = (url, options) => new Promise((resolve, reject) => pending.push({
    url, signal: options.signal, reject,
    reply: id => resolve({ ok: true, json: async () => ({ ok: true, data: { id } }) }),
    replyList: (items, pagination, summary = {}) => resolve({ ok: true, json: async () => ({ ok: true, items, pagination, summary }) }),
    replyBody: body => resolve({ok:true,json:async()=>body}),
  }))
  const state = new Function('ref', 'computed', 'defineProps', 'fetch', 'route', 'watch', 'onMounted', 'onBeforeUnmount',
    outputText + '\nreturn {load,detail,items,summary,error,loading,pagination,totalPages,changePage,applyFilters,summaryMoney,recordSub,stockLabel:typeof stockLabel==="undefined"?null:stockLabel,financeRecordMoney:typeof financeRecordMoney==="undefined"?null:financeRecordMoney,financePageMoney:typeof financePageMoney==="undefined"?null:financePageMoney,keyword,status,statuses,detailRows};')(
    value => ({ value }), fn => ({ get value() { return fn() } }),
    () => ({ kind, title: '数据' }), fetch, route, () => {}, () => {}, fn => { unmount = fn },
  )
  return { ...state, pending, route, unmount: () => unmount() }
}

test('current product displays normally and ignores a late success from the previous route', async () => {
  const f = fixture()
  const a = f.load()
  f.route.value.path = '/products/b'
  const b = f.load()
  assert.equal(f.pending[0].signal?.aborted, true)
  f.pending[1].reply('b')
  await b
  f.pending[0].reply('a')
  await a
  assert.deepEqual(f.detail.value, { id: 'b' })
  assert.equal(f.error.value, '')
})

test('old failures cannot end the current loading state, and unmount cancels current work', async () => {
  const f = fixture()
  const initial = f.load()
  f.pending[0].reply('a')
  await initial
  const previous = f.load()
  f.route.value.path = '/products/b'
  const current = f.load()
  assert.equal(f.detail.value, undefined)
  f.pending[1].reject(Error('late error'))
  await previous
  assert.equal(f.loading.value, true)
  assert.equal(f.error.value, '')
  assert.equal(f.pending[2].signal?.aborted, false)
  f.unmount()
  assert.equal(f.pending[2].signal?.aborted, true)
  f.pending[2].reply('b')
  await current
  assert.equal(f.detail.value, undefined)
})

test('seller data lists paginate through server totals and filters reset to page one', async () => {
  const f = fixture()
  f.route.value.path = '/products'
  const first = f.load()
  assert.match(f.pending[0].url, /page=1/)
  f.pending[0].replyList([{ id: 1 }], { page: 1, pageSize: 20, total: 45 })
  await first
  assert.equal(f.pagination.value.total, 45)
  assert.equal(f.totalPages.value, 3)

  const second = f.changePage(1)
  assert.match(f.pending[1].url, /page=2/)
  f.pending[1].replyList([{ id: 21 }], { page: 2, pageSize: 20, total: 45 })
  await second
  assert.equal(f.pagination.value.page, 2)

  f.keyword.value = '茶'
  const filtered = f.applyFilters()
  assert.match(f.pending[2].url, /page=1/)
  assert.match(f.pending[2].url, /keyword=%E8%8C%B6/)
  f.pending[2].replyList([{ id: 1 }], { page: 1, pageSize: 20, total: 1 })
  await filtered
  assert.equal(f.pagination.value.page, 1)
})

test('finance metrics distinguish unavailable totals from a real zero', () => {
  const f = fixture()
  assert.equal(f.summaryMoney(null), '—')
  assert.equal(f.summaryMoney(undefined), '—')
  assert.equal(f.summaryMoney('0.00'), '¥0.00')
})

test('detail response cannot display data belonging to a different record or false success',async()=>{
 for(const body of [{ok:true,data:{id:'b'}},{ok:'true',data:{id:'a'}},{ok:true,data:[]},{ok:true,data:null}]){
  const f=fixture(),done=f.load()
  f.pending[0].replyBody(body)
  await done
  assert.equal(f.detail.value,undefined)
  assert.ok(f.error.value)
 }
})
test('malformed data page results do not replace valid items or pagination',async()=>{
 const f=fixture();f.route.value.path='/products'
 const first=f.load()
 f.pending[0].replyList([{id:1}],{page:1,pageSize:20,total:45})
 await first
 for(const body of [
  {ok:true,items:[],pagination:null},
  {ok:true,items:{},pagination:{page:1,pageSize:20,total:45}},
  {ok:true,items:[{id:2},{id:2}],pagination:{page:1,pageSize:20,total:45}},
  {ok:true,items:[{id:2}],pagination:{page:1,pageSize:20,total:false}},
  {ok:true,items:[{id:2}],pagination:{page:1,pageSize:20,total:0}},
  {ok:true,items:[{id:2}],pagination:{page:1,pageSize:20,total:45},summary:[]}
 ]){
  const refresh=f.load();f.pending.at(-1).replyBody(body);await refresh
  assert.deepEqual(f.items.value,[{id:1}])
  assert.deepEqual(f.pagination.value,{page:1,pageSize:20,total:45})
  assert.ok(f.error.value)
 }
 for(const invalid of [false,[],{},' '])assert.equal(f.summaryMoney(invalid),'—')
})
test('seller can return to an available page after concurrent removal shrinks total pages',async()=>{
 const f=fixture();f.route.value.path='/products';f.pagination.value.page=5
 const start=f.load()
 f.pending[0].replyList([],{page:5,pageSize:20,total:5})
 await start
 assert.equal(f.totalPages.value,1)
 assert.match(raw,/pagination\.total > pagination\.pageSize \|\| pagination\.page > 1/)
 const back=f.changePage(-1)
 assert.match(f.pending[1].url,/page=1/)
 f.pending[1].replyList([{id:1}],{page:1,pageSize:20,total:5})
 await back
 assert.equal(f.pagination.value.page,1)
})

test('finance shows exact per-currency totals and unavailable data without false yuan amounts',()=>{
 const f=fixture()
 assert.equal(f.summaryMoney('999999999999999999.99'),'¥999999999999999999.99')
 assert.equal(f.financeRecordMoney({amount:'12.50',currency:'USD'}),'USD 12.50')
 assert.equal(f.financeRecordMoney({amount:'0.00',currency:'CNY'}),'¥0.00')
 assert.equal(f.financeRecordMoney({amount:null,currency:'CNY'}),'—')
 assert.equal(f.financeRecordMoney({amount:'12.50'}),'12.50（币种未知）')
 assert.equal(f.financePageMoney({totalIncomeByCurrency:[{currency:'CNY',amount:'0.02'},{currency:'USD',amount:'1.00'}]}),'¥0.02 / USD 1.00')
 assert.equal(f.financePageMoney({totalIncome:null,totalIncomeByCurrency:null}),'—')
 assert.equal(f.financePageMoney({totalIncome:'0.00',totalIncomeByCurrency:[]}),'0.00')
})

test('product list and detail stock label preserves unlimited and unknown rather than showing zero',()=>{
 const f=fixture()
 assert.match(f.recordSub({stock:-1}),/库存 不限/)
 assert.match(f.recordSub({stock:null}),/库存 未确认/)
 assert.match(f.recordSub({stock:0}),/库存 0/)
 assert.equal(f.stockLabel(-1),'不限')
 assert.equal(f.stockLabel(null),'未确认')
 assert.equal(f.summaryMoney(null),'—')
})

test('order list and detail distinguish native status filters and original paid amount from order price',async()=>{
 const f=fixture('orders')
 assert.deepEqual((f.statuses.value??f.statuses).map(x=>x[1]),['pending_payment','paid','fulfilling','partially_delivered','delivered','completed','canceled','partially_refunded','refunded'])
 f.route.value.path='/orders'
 f.status.value='canceled'
 const request=f.applyFilters()
 assert.match(f.pending[0].url,/status=canceled/)
 f.pending[0].replyList([{id:1}],{page:1,pageSize:20,total:1})
 await request
 f.detail.value={id:1,amount:'12.50',payAmount:null,refundedAmount:'0.00',currency:'USD'}
 const rows=Object.fromEntries(f.detailRows.value.map(row=>[row.key,row.value]))
 assert.equal(rows.amount,'USD 12.50')
 assert.equal(rows.payAmount,'—')
 assert.equal(rows.refundedAmount,'USD 0.00')
 assert.match(raw,/financeRecordMoney\(\{amount:x.amount,currency:x.currency\}\)/)
 assert.doesNotMatch(raw,/x.payAmount \|\| x.amount \|\| '0.00'/)
})

test('product status filters send native is_active and reject mismatched rows',async()=>{
 const f=fixture('products');f.route.value.path='/products'
 for(const [selected,expected] of [['on_sale','true'],['off_sale','false']]){
  f.status.value=selected
  const pending=f.applyFilters()
  const url=new URL(f.pending.at(-1).url,'https://fixture.invalid')
  assert.equal(url.searchParams.get('is_active'),expected)
  assert.equal(url.searchParams.has('status'),false)
  f.pending.at(-1).replyList([{id:1,status:selected}],{page:1,pageSize:20,total:1})
  await pending
  assert.equal(f.error.value,'')
  assert.equal(f.items.value[0].status,selected)
  const invalid=f.load()
  f.pending.at(-1).replyList([{id:2,status:selected==='on_sale'?'off_sale':'on_sale'}],{page:1,pageSize:20,total:1})
  await invalid
  assert.match(f.error.value,/状态筛选响应不匹配/)
  assert.equal(f.items.value[0].status,selected)
 }
 f.status.value=''
 const all=f.applyFilters()
 assert.equal(new URL(f.pending.at(-1).url,'https://fixture.invalid').searchParams.has('is_active'),false)
 f.pending.at(-1).replyList([{id:1,status:'on_sale'},{id:2,status:'off_sale'}],{page:1,pageSize:20,total:2})
 await all
 assert.equal(f.error.value,'')
 assert.equal(f.items.value.length,2)
})
