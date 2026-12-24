<template>
  <div class="page data-page">
    <TopBar
      :title="isDetail ? detailTitle : title"
      :back="isDetail"
      :fallback="`/${kind}`"
    />

    <section v-if="!isDetail && kind!=='settings'" class="filters">
      <input v-model="keyword" :placeholder="placeholder" @keyup.enter="applyFilters">
      <select v-if="kind!=='finance'" v-model="status" @change="applyFilters">
        <option value="">全部状态</option>
        <option v-for="x in statuses" :key="x[1]" :value="x[1]">{{x[0]}}</option>
      </select>
      <button @click="applyFilters">查询</button>
    </section>

    <p v-if="loading" class="empty">加载中...</p>

    <section v-else-if="error" class="card error-state">
      <p>{{error}}</p>
      <button @click="load">重试</button>
    </section>

    <template v-else-if="isDetail">
      <section class="card detail nice-detail">
        <div v-if="detail?.cover" class="detail-cover">
          <img :src="detail.cover" alt="商品图片">
        </div>

        <h2>{{detailTitle}}</h2>

        <p v-for="row in detailRows" :key="row.key">
          <b>{{row.label}}</b>
          <span>{{row.value}}</span>
        </p>
      </section>
    </template>

    <template v-else-if="kind==='settings'">
      <section class="card detail">
        <h2>{{data.siteName || 'Dujiao-Next'}}</h2>
        <p><b>Dujiao API</b><span>{{data.integrations?.dujiao?'已连接':'未连接'}}</span></p>
        <p><b>LHC</b><span>{{data.integrations?.lhc?'已连接':'未连接'}}</span></p>
        <p><b>支付配置</b><span>{{data.paymentConfigured?'已配置':'未确认'}}</span></p>
        <p><b>发货配置</b><span>{{data.fulfillmentConfigured?'已配置':'未确认'}}</span></p>
      </section>
    </template>

    <template v-else>
      <section v-if="kind==='finance'" class="core summary">
        <article><span>今日收入</span><b>{{summaryMoney(summary.todayIncome)}}</b></article>
        <article><span>当前页支付流水金额</span><b>{{financePageMoney(summary)}}</b></article>
        <article><span>退款统计</span><b>{{summaryMoney(summary.refundAmount)}}</b></article>
      </section>

      <p v-if="!items.length" class="empty">{{empty}}</p>

      <section class="records product-records">
        <article v-for="x in items" :key="x.id" @click="open(x.id)">
          <img v-if="kind==='products' && x.cover" class="record-cover" :src="x.cover" alt="商品图">
          <div>
            <strong>{{recordTitle(x)}}</strong>
            <small>{{recordSub(x)}}</small>
          </div>
          <div>
            <b>{{kind==='finance'?financeRecordMoney(x):kind==='products'?summaryMoney(x.price):financeRecordMoney({amount:x.amount,currency:x.currency})}}</b>
            <span>{{x.statusText}}</span>
            <small>{{x.createdAt}}</small>
          </div>
        </article>
      </section>
      <div v-if="pagination.total > pagination.pageSize || pagination.page > 1" class="data-pagination">
        <button type="button" :disabled="loading || pagination.page <= 1" @click="changePage(-1)">上一页</button>
        <span>第 {{pagination.page}} / {{totalPages}} 页 · 共 {{pagination.total}} 条</span>
        <button type="button" :disabled="loading || pagination.page >= totalPages" @click="changePage(1)">下一页</button>
      </div>
    </template>
    <section v-if="kind==='settings'" class="logout-controls">
      <p v-if="logoutError" role="alert" class="error">{{logoutError}}</p>
      <button type="button" class="logout" :disabled="logoutPending" @click="logout">{{logoutPending?'退出中...':'退出登录'}}</button>
    </section>
  </div>
</template>

<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import TopBar from '../components/TopBar.vue'
import {navigate,route} from '../router'
import {logout,logoutPending,logoutError} from '../auth'

const props=defineProps<{kind:string,title:string}>()

const loading=ref(false)
const error=ref('')
const items=ref<any[]>([])
const data=ref<any>({})
const detail=ref<any>()
const summary=ref<any>({})
const pagination=ref({page:1,pageSize:20,total:0})
const totalPages=computed(()=>Math.max(1,Math.ceil((Number(pagination.value.total)||0)/Math.max(1,Number(pagination.value.pageSize)||20))))
const keyword=ref('')
const status=ref('')

const statuses=computed(()=>props.kind==='orders'?[
  ['待付款','pending_payment'],
  ['已支付','paid'],
  ['发货中','fulfilling'],
  ['部分发货','partially_delivered'],
  ['已发货','delivered'],
  ['已完成','completed'],
  ['已关闭','canceled'],
  ['部分退款','partially_refunded'],
  ['已退款','refunded']
]:props.kind==='products'?[['上架','on_sale'],['下架','off_sale']]:[])

const empty=props.kind==='orders'?'暂无订单':props.kind==='products'?'暂无商品':'暂无财务记录'
const placeholder=computed(()=>props.kind==='products'?'搜索商品名称':props.kind==='orders'?'搜索订单号、买家或商品':'搜索订单号')
const isDetail=computed(()=>Boolean(route.value.path.match(new RegExp(`^/${props.kind}/([^/]+)$`))))

const detailTitle=computed(()=>{
  const d=detail.value||{}
  if(props.kind==='products')return d.title||`商品 #${d.id||''}`
  if(props.kind==='orders')return d.orderNo||`订单 #${d.id||''}`
  return props.title
})

const detailRows=computed(()=>{
  const d=detail.value||{}
  const map:any=props.kind==='products'
    ? {
        id:'ID',
        title:'商品名称',
        price:'价格',
        stock:'库存',
        statusText:'状态',
        categoryName:'分类',
        purchaseType:'购买类型',
        fulfillmentType:'发货类型',
        description:'商品描述',
        createdAt:'创建时间',
        updatedAt:'更新时间'
      }
    : {
        id:'ID',
        orderNo:'订单号',
        buyerName:'买家',
        buyerContact:'联系方式',
        productTitle:'商品',
        amount:'订单金额',
        payAmount:'原支付金额',
        refundedAmount:'已退款金额',
        statusText:'状态',
        deliveryStatus:'发货状态',
        createdAt:'创建时间',
        paidAt:'支付时间',
        remark:'备注'
      }

  return Object.entries(map)
    .map(([key,label])=>({key,label,value:key==='stock'?stockLabel(d[key]):props.kind==='orders'&&['amount','payAmount','refundedAmount'].includes(key)?financeRecordMoney({amount:d[key],currency:d.currency}):formatValue(d[key])}))
    .filter(x=>x.value!==''&&x.value!==undefined&&x.value!==null)
})

function summaryMoney(value:any,currency='CNY'){
  if(typeof value==='number'){
    if(!Number.isFinite(value)||!Number.isSafeInteger(Math.round(value*100)))return '—'
    const fixed=value.toFixed(2)
    if(Number(fixed)!==value)return '—'
    value=fixed
  }
  if(typeof value!=='string')return '—'
  const match=/^(-?)(\d{1,40})(?:\.(\d{1,2}))?$/.exec(value.trim())
  if(!match)return '—'
  const amount=match[1]+match[2].replace(/^0+(?=\d)/,'')+'.'+(match[3]??'').padEnd(2,'0')
  const prefix=currency==='CNY'?'¥':/^[A-Z][A-Z0-9]{2,7}$/.test(currency)?currency+' ':''
  return prefix+amount
}
function financeRecordMoney(record:any){
  const currency=typeof record?.currency==='string'&&/^[A-Z][A-Z0-9]{2,7}$/.test(record.currency)?record.currency:''
  const amount=summaryMoney(record?.amount,currency)
  return amount==='—'||currency?amount:amount+'（币种未知）'
}
function financePageMoney(data:any){
  if(Array.isArray(data?.totalIncomeByCurrency)&&data.totalIncomeByCurrency.length){
    const values=data.totalIncomeByCurrency.map((row:any)=>financeRecordMoney(row))
    return values.some((v:string)=>v==='—'||v.includes('币种未知'))?'—':values.join(' / ')
  }
  if(Array.isArray(data?.totalIncomeByCurrency)&&data.totalIncomeByCurrency.length===0&&data.totalIncome==='0.00')return '0.00'
  return financeRecordMoney({amount:data?.totalIncome,currency:data?.totalIncomeCurrency})
}

function formatValue(v:any){
  if(v===undefined||v===null)return ''
  if(typeof v==='boolean')return v?'是':'否'
  if(typeof v==='number')return String(v)
  if(typeof v==='string')return v
  if(Array.isArray(v))return v.length?`${v.length} 项`:''
  if(typeof v==='object'){
    return v['zh-CN']||v['zh_CN']||v.zh||v['zh-TW']||v['en-US']||''
  }
  return String(v)
}

function recordTitle(x:any){
  if(props.kind==='products')return x.title || `商品 #${x.id}`
  if(props.kind==='orders')return x.orderNo || `订单 #${x.id}`
  return x.typeText || '记录'
}

function stockLabel(value:any){
  return value===-1?'不限':Number.isSafeInteger(value)&&value>=0?String(value):'未确认'
}
function recordSub(x:any){
  if(props.kind==='products')return [x.categoryName, `库存 ${stockLabel(x.stock)}`].filter(Boolean).join(' · ')
  if(props.kind==='orders')return [x.productTitle, x.buyerName].filter(Boolean).join(' · ')
  return x.channel || ''
}

function isRecord(value:any): value is Record<string,any>{
  return Boolean(value&&typeof value==='object'&&!Array.isArray(value))
}
function validRecordId(value:any){
  return typeof value==='string'&&value.trim()===value&&value.length>0?value:Number.isSafeInteger(value)&&value>0?String(value):''
}
function pageInteger(value:any,min:number){
  if(typeof value!=='number'&&!(typeof value==='string'&&/^\d+$/.test(value)))return null
  const n=Number(value)
  return Number.isSafeInteger(n)&&n>=min?n:null
}

let activeLoad: AbortController | undefined
let loadedPath: string | undefined

function cancelLoad() {
  const previous = activeLoad
  activeLoad = undefined
  previous?.abort()
}

async function load(){
  const path = route.value.path
  cancelLoad()
  const request = new AbortController()
  activeLoad = request
  if (loadedPath !== path) detail.value = undefined
  loadedPath = path
  loading.value=true
  error.value=''
  try{
    const id=path.match(new RegExp(`^/${props.kind}/([^/]+)$`))?.[1]
    const requestedPage=pagination.value.page
    const selectedStatus=status.value
    const q=new URLSearchParams({page:String(requestedPage),pageSize:String(pagination.value.pageSize),keyword:keyword.value})
    if(props.kind==='products'){
      if(selectedStatus==='on_sale'||selectedStatus==='off_sale')q.set('is_active',selectedStatus==='on_sale'?'true':'false')
    }else if(selectedStatus)q.set('status',selectedStatus)
    const url=`/api/koshop-seller/${props.kind}${id?'/'+id:'?'+q}`
    const r=await fetch(url,{credentials:'include',signal:request.signal})
    const j=await r.json()
    if(activeLoad !== request) return
    if(!r.ok||j?.ok!==true)throw Error(typeof j?.message==='string'&&j.message?j.message:'数据接口未确认成功')
    if(id){
      if(!isRecord(j.data)||validRecordId(j.data.id)!==decodeURIComponent(id))throw Error('详情响应与当前记录不匹配')
      detail.value=j.data
    }else if(props.kind==='settings'){
      if(!isRecord(j.data))throw Error('设置响应格式异常')
      data.value=j.data
    }else{
      if(!Array.isArray(j.items)||j.items.some((x:any)=>!isRecord(x)||!validRecordId(x.id)))throw Error('列表响应格式异常')
      if(props.kind==='products'&&['on_sale','off_sale'].includes(selectedStatus)&&j.items.some((x:any)=>x.status!==selectedStatus))throw Error('商品状态筛选响应不匹配')
      const ids=j.items.map((x:any)=>validRecordId(x.id))
      if(new Set(ids).size!==ids.length)throw Error('列表记录标识重复')
      if(!isRecord(j.pagination))throw Error('分页响应格式异常')
      const p=j.pagination
      const page=pageInteger(p.page,1),pageSize=pageInteger(p.pageSize,1),total=pageInteger(p.total,0)
      if(page===null||pageSize===null||total===null||j.items.length>pageSize||j.items.length>total)throw Error('分页响应格式异常')
      if(j.summary!==undefined&&!isRecord(j.summary))throw Error('汇总响应格式异常')
      // Commit the complete validated response together; never combine a new
      // list with stale or invented pagination metadata.
      items.value=j.items
      summary.value=j.summary??{}
      pagination.value={page,pageSize,total}
    }
  }catch(e:any){
    if(activeLoad === request) error.value=e.message||'Dujiao Admin 接口暂不可用'
  }finally{
    if(activeLoad === request) {
      activeLoad = undefined
      loading.value=false
    }
  }
}

function applyFilters(){
  pagination.value.page=1
  return load()
}

function changePage(delta:number){
  const proposed=pagination.value.page+delta
  const next=delta<0?Math.min(proposed,totalPages.value):proposed
  if(next<1||next>totalPages.value||loading.value||next===pagination.value.page)return
  pagination.value.page=next
  return load()
}

function open(id:any){
  if(['orders','products'].includes(props.kind))navigate(`/${props.kind}/${id}`)
}

watch(()=>route.value.path,()=>load())
onMounted(load)
onBeforeUnmount(cancelLoad)
</script>

<style scoped>
.data-pagination{display:flex;align-items:center;justify-content:center;gap:12px;padding:18px 0;color:#64748b;font-size:13px}
.data-pagination button{border:1px solid #e2e8f0;border-radius:8px;background:#fff;padding:8px 12px;color:#334155}
.data-pagination button:disabled{cursor:not-allowed;opacity:.45}
</style>
