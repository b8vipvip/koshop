<template>
  <div class="page">
    <header class="message-head">
      <div class="tabs">
        <button v-for="t in tabs" :key="t.key" :class="{active:tab===t.key}" @click="select('tab',t.key)">{{t.label}}</button>
      </div>
      <input v-if="searchOpen" v-model="keyword" class="message-search" placeholder="搜索买家、消息或会话编号" @input="scheduleSearch" />
      <button type="button" aria-label="搜索会话" @click="toggleSearch"><Search/></button>
      <button type="button" class="history-link" @click="navigate('/messages/history')">历史会话</button>
    </header>

    <div class="chips">
      <button v-for="f in filters" :key="f.key" :class="{active:filter===f.key}" @click="select('filter',f.key)">{{f.label}}</button>
    </div>

    <ConversationList
      :items="items"
      :active-id="String(route.chatId || '')"
      :flag-pending="flagPending"
      @toggle-star="toggleFlag($event,'star')"
      @toggle-pin="toggleFlag($event,'pin')"
    />
    <div v-if="loading && !items.length" class="empty">加载中…</div>
    <div v-if="canLoadMore" class="load-more">
      <button type="button" :disabled="loading" @click="loadMore">{{loading ? '正在加载…' : (truncated && candidateLimit < 500 ? '继续扫描更多会话' : '加载更多会话')}}（{{items.length}} / {{availableTotal}}）</button>
    </div>
    <div v-else-if="scanLimited" class="truncated-note">已扫描最近 {{candidateLimit}} 条会话，仍有更多记录；请缩小筛选范围。</div>
    <div v-if="tip" class="toast">{{tip}}</div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, computed } from 'vue'
import { route, navigate } from '../router'
import { Search } from 'lucide-vue-next'
import ConversationList from '../components/ConversationList.vue'
import { conversationRefreshPlan, canLoadMoreConversations, isConversationScanLimited, validateLiveConversationPage } from '../utils/conversation-list.mjs'

const tabs = [
  { key: 'reception', label: '接待' },
  { key: 'important', label: '重要' },
  { key: 'trade', label: '交易' },
  { key: 'shop', label: '店铺' },
  { key: 'marketing', label: '营销' },
]
const filters = [
  { key: 'online', label: '在线' },
  { key: 'starred', label: '星标' },
  { key: 'closed', label: '已关闭' },
]
const items = ref<any[]>([])
const loading = ref(false)
const tip = ref('')
const tab = ref('reception')
const filter = ref('online')
const searchOpen = ref(false)
const keyword = ref('')
const displayLimit = ref(100)
const availableTotal = ref(0)
const candidateLimit = ref(100)
const truncated = ref(false)
let timer: number | undefined
let searchTimer: number | undefined
let active: AbortController | undefined
const flagControllers = new Set<AbortController>()
const flagRequests = new Map<string,AbortController>()
const flagPending = ref<Record<string,boolean>>({})
let activeKey = ''
let activeIsPoll = false
let searchVersion = 0
let lastExpandedAt = -Infinity

const canLoadMore = computed(() => canLoadMoreConversations({
  availableTotal: availableTotal.value,
  displayLimit: displayLimit.value,
  truncated: truncated.value,
  candidateLimit: candidateLimit.value,
}))
const scanLimited = computed(() => isConversationScanLimited({
  availableTotal: availableTotal.value,
  displayLimit: displayLimit.value,
  truncated: truncated.value,
  candidateLimit: candidateLimit.value,
}))

async function load(background = false, requestedLimit = displayLimit.value) {
  if (background && (searchTimer !== undefined || (active && !activeIsPoll))) return
  const now = performance.now()
  const plan = conversationRefreshPlan({
    background, displayLimit: requestedLimit, tab: tab.value, filter: filter.value,
    keyword: keyword.value, now, lastExpandedAt,
  })
  if (!plan) return
  const query = new URLSearchParams({
    page: '1',
    pageSize: String(plan.pageSize),
    tab: tab.value,
    filter: filter.value,
  })
  if (keyword.value.trim()) query.set('keyword', keyword.value.trim())
  if (plan.poll) query.set('poll', '1')
  const requestKey = query.toString()
  if (active && activeKey === requestKey) return

  active?.abort()
  const controller = new AbortController()
  active = controller
  activeKey = requestKey
  activeIsPoll = background
  if (plan.expanded) lastExpandedAt = now
  if (!background) loading.value = true
  let timedOut = false
  let onAbort: () => void
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('会话请求已取消', 'AbortError'))
    controller.signal.addEventListener('abort', onAbort, { once:true })
  })
  const deadline = window.setTimeout(() => { timedOut=true; controller.abort() }, 15000)
  try {
    const work = (async () => {
      const response = await fetch('/api/koshop-seller/messages/conversations?' + requestKey, { signal: controller.signal })
      // Do not retain old authorized rows while a definitive denial body hangs.
      const denied = !response.ok && [401,403,404].includes(response.status)
      if (denied || controller.signal.aborted || active !== controller) {
        void response.body?.cancel().catch(() => {})
        return {response,denied,data:{}}
      }
      return {response,denied,data:await response.json().catch(() => ({}))}
    })()
    const {response,denied,data} = await Promise.race([work,interrupted])
    if (controller.signal.aborted || active !== controller) return
    if (!response.ok || !data.ok) {
      if (denied) resetPagination()
      throw new Error(denied?'会话授权已变更，请重新查询。':(data.message || '会话加载失败'))
    }
    const verified=validateLiveConversationPage(data,plan)
    if (!verified) throw new Error('会话分页响应异常，请重试')
    // Only a verified complete response may replace the authorized snapshot
    // or commit an expanded window; never interpret invalid data as empty.
    items.value = verified.items
    displayLimit.value = verified.pageSize
    availableTotal.value = verified.availableTotal
    candidateLimit.value = verified.candidateLimit
    truncated.value = verified.truncated
    tip.value = ''
  } catch (error: any) {
    if (active === controller && (timedOut || error?.name !== 'AbortError')) {
      tip.value = timedOut?'会话加载超时，请重试':(error.message || '会话加载失败')
    }
  } finally {
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort', onAbort!)
    if (active === controller) {
      active = undefined
      activeKey = ''
      activeIsPoll = false
      loading.value = false
    }
  }
}

function resetPagination() {
  displayLimit.value = 100
  availableTotal.value = 0
  candidateLimit.value = 100
  truncated.value = false
  items.value = []
}

function scheduleSearch() {
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  const version = ++searchVersion
  active?.abort()
  active = undefined
  activeKey = ''
  activeIsPoll = false
  loading.value = false
  resetPagination()
  searchTimer = window.setTimeout(() => {
    if (version === searchVersion) {
      searchTimer = undefined
      void load(false)
    }
  }, 180)
}

function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (!searchOpen.value) {
    keyword.value = ''
    scheduleSearch()
  }
}

function select(type: 'tab' | 'filter', value: string) {
  if (type === 'tab') tab.value = value
  else filter.value = value
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  searchTimer = undefined
  searchVersion++
  active?.abort()
  active = undefined
  activeKey = ''
  activeIsPoll = false
  loading.value = false
  resetPagination()
  void load(false)
}

async function loadMore() {
  if (!canLoadMore.value || loading.value) return
  await load(false, Math.min(500, displayLimit.value + 100))
}

async function toggleFlag(chat: any, kind: 'star' | 'pin') {
  const rawId=chat?.id
  const id=typeof rawId==='string'&&/^[1-9][0-9]*$/.test(rawId)?Number(rawId):rawId
  if (!Number.isSafeInteger(id)||id<=0||document.hidden||!['star','pin'].includes(kind)) return
  const key=kind==='star'?'isStarred':'isPinned'
  const requestKey=`${id}:${kind}`
  if (flagRequests.has(requestKey)) return
  const intended=!Boolean(chat[key])
  const version=searchVersion
  const controller=new AbortController()
  flagRequests.set(requestKey,controller)
  flagControllers.add(controller)
  flagPending.value={...flagPending.value,[requestKey]:true}
  const ownsFlag=()=>flagRequests.get(requestKey)===controller
  const viewCurrent=()=>ownsFlag()&&searchVersion===version&&!document.hidden
  let timedOut=false
  let onAbort:()=>void
  const interrupted=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new DOMException('会话标记请求已取消','AbortError'))
    controller.signal.addEventListener('abort',onAbort,{once:true})
  })
  const deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
  try {
    const work=(async()=>{
      const response=await fetch(`/api/koshop-seller/messages/conversations/${id}/${kind}`,{
        method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({value:intended}),
        signal:controller.signal,
      })
      if(controller.signal.aborted||!ownsFlag()){
        void response.body?.cancel().catch(()=>{})
        return {response,data:{}}
      }
      return {response,data:await response.json().catch(()=>({}))}
    })()
    const {response,data}=await Promise.race([work,interrupted])
    clearTimeout(deadline)
    if(controller.signal.aborted||!ownsFlag())return
    if(!response.ok){
      throw new Error(response.status>=500?'会话标记结果未确认，请刷新后核对。':(data.message||'更新会话标记失败'))
    }
    if(data?.ok!==true||data.value!==intended)throw new Error('会话标记结果未确认，请刷新后核对。')
    if(viewCurrent()){
      // A confirmed explicit value can update just this row while the full
      // authorized list is refreshed. Never replay a toggle automatically.
      items.value=items.value.map(item=>Number(item.id)===id?{...item,[key]:intended}:item)
      // An explicit expansion is already refreshing the selected view.
      if(!active||activeIsPoll)await load(false)
    }
  }catch(error:any){
    if(viewCurrent()&&(timedOut||error?.name!=='AbortError')){
      tip.value=timedOut?'会话标记结果未确认，请刷新后核对。':(error.message||'更新会话标记失败')
    }
  }finally{
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort',onAbort!)
    flagControllers.delete(controller)
    if(ownsFlag()){
      flagRequests.delete(requestKey)
      const next={...flagPending.value};delete next[requestKey];flagPending.value=next
    }
  }
}

function stop() {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
  active?.abort()
  active = undefined
  for (const controller of flagControllers) controller.abort()
  flagControllers.clear()
  flagRequests.clear()
  flagPending.value={}
  activeKey = ''
  activeIsPoll = false
  loading.value = false
}

function start() {
  stop()
  void load(false)
  timer = window.setInterval(() => void load(true), 2500)
}

function visibility() {
  if (document.hidden) {
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer)
      searchTimer = undefined
    }
    searchVersion++
    stop()
  } else start()
}

onMounted(() => {
  document.addEventListener('visibilitychange', visibility)
  start()
})

onBeforeUnmount(() => {
  stop()
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  searchVersion++
  document.removeEventListener('visibilitychange', visibility)
})
</script>

<style scoped>
.history-link{border:1px solid #e2e8f0;border-radius:8px;background:#fff;padding:7px 10px;color:#475569;font-size:13px;white-space:nowrap}
</style>
