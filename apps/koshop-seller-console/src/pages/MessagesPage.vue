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
import { mergeConversationItems, canLoadMoreConversations, isConversationScanLimited } from '../utils/conversation-list.mjs'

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
let activeKey = ''
let activeIsPoll = false
let searchVersion = 0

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

async function load(poll = false) {
  const query = new URLSearchParams({
    page: '1',
    pageSize: String(poll ? 100 : displayLimit.value),
    tab: tab.value,
    filter: filter.value,
  })
  if (keyword.value.trim()) query.set('keyword', keyword.value.trim())
  if (poll) query.set('poll', '1')
  const requestKey = query.toString()
  if (poll && active && !activeIsPoll) return
  if (active && activeKey === requestKey) return

  active?.abort()
  const controller = new AbortController()
  active = controller
  activeKey = requestKey
  activeIsPoll = poll
  if (!poll) loading.value = true
  try {
    const response = await fetch('/api/koshop-seller/messages/conversations?' + requestKey, { signal: controller.signal })
    const data = await response.json().catch(() => ({}))
    if (controller.signal.aborted || active !== controller) return
    if (!response.ok || !data.ok) throw new Error(data.message || '会话加载失败')
    if (poll) {
      items.value = mergeConversationItems(items.value, data.items || [])
    } else {
      items.value = data.items || []
      availableTotal.value = Number(data.pagination?.availableTotal || 0)
      candidateLimit.value = Number(data.pagination?.candidateLimit || displayLimit.value)
      truncated.value = Boolean(data.pagination?.truncated)
    }
    tip.value = ''
  } catch (error: any) {
    if (error?.name !== 'AbortError' && active === controller) tip.value = error.message || '会话加载失败'
  } finally {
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
    if (version === searchVersion) void load(false)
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
  displayLimit.value = Math.min(500, displayLimit.value + 100)
  await load(false)
}

async function toggleFlag(chat: any, kind: 'star' | 'pin') {
  const key = kind === 'star' ? 'isStarred' : 'isPinned'
  const controller = new AbortController()
  flagControllers.add(controller)
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${chat.id}/${kind}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: !chat[key] }),
      signal: controller.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (controller.signal.aborted) return
    if (!response.ok || !data.ok) throw new Error(data.message || '更新会话标记失败')
    await load(false)
  } catch (error: any) {
    if (error?.name !== 'AbortError' && !controller.signal.aborted) tip.value = error.message || '更新会话标记失败'
  } finally {
    flagControllers.delete(controller)
  }
}

function stop() {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
  active?.abort()
  active = undefined
  for (const controller of flagControllers) controller.abort()
  flagControllers.clear()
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
