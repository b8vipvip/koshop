<template>
  <div class="page">
    <header class="message-head">
      <div class="tabs">
        <button v-for="t in tabs" :key="t.key" :class="{active:tab===t.key}" @click="select('tab',t.key)">{{t.label}}</button>
      </div>
      <input v-if="searchOpen" v-model="keyword" class="message-search" placeholder="搜索买家、消息或会话编号" @input="scheduleSearch" />
      <button type="button" aria-label="搜索会话" @click="toggleSearch"><Search/></button>
      <button type="button" aria-label="更多设置" @click="settings=true"><Ellipsis/></button>
    </header>

    <div class="chips">
      <button v-for="f in filters" :key="f.key" :class="{active:filter===f.key}" @click="select('filter',f.key)">{{f.label}}</button>
    </div>

    <ConversationList
      :items="items"
      :active-id="String(route.params.id || '')"
      @toggle-star="toggleFlag($event,'star')"
      @toggle-pin="toggleFlag($event,'pin')"
    />
    <div v-if="loading" class="empty">加载中…</div>
    <div v-if="truncated" class="truncated-note">当前仅扫描最近 {{candidateLimit}} 条会话，请缩小筛选范围以查找更多。</div>
    <div v-if="tip" class="toast">{{tip}}</div>

    <div v-if="settings" class="sheet-mask" @click.self="settings=false">
      <div class="sheet">
        <h3>接待设置</h3>
        <button v-for="s in settingsItems" :key="s" @click="tip=s+'功能暂未开放'">{{s}}</button>
        <button @click="settings=false">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { Ellipsis, Search } from 'lucide-vue-next'
import ConversationList from '../components/ConversationList.vue'

const route = useRoute()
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
const settingsItems = ['接待规则', '消息通知', '快捷短语']
const items = ref<any[]>([])
const loading = ref(false)
const truncated = ref(false)
const candidateLimit = ref(100)
const tip = ref('')
const settings = ref(false)
const tab = ref('reception')
const filter = ref('online')
const searchOpen = ref(false)
const keyword = ref('')
let timer: number | undefined
let searchTimer: number | undefined
let active: AbortController | undefined
let activeKey = ''
let searchVersion = 0

async function load() {
  const query = new URLSearchParams({
    page: '1',
    pageSize: '100',
    tab: tab.value,
    filter: filter.value,
  })
  if (keyword.value.trim()) query.set('keyword', keyword.value.trim())
  const requestKey = query.toString()
  if (active && activeKey === requestKey) return

  active?.abort()
  const controller = new AbortController()
  active = controller
  activeKey = requestKey
  loading.value = true
  try {
    const response = await fetch('/api/koshop-seller/messages/conversations?' + requestKey, { signal: controller.signal })
    const data = await response.json().catch(() => ({}))
    if (controller.signal.aborted || active !== controller) return
    if (!response.ok || !data.ok) throw new Error(data.message || '会话加载失败')
    items.value = data.items || []
    truncated.value = Boolean(data.pagination?.truncated)
    candidateLimit.value = Number(data.pagination?.candidateLimit || 100)
    tip.value = ''
  } catch (error: any) {
    if (error?.name !== 'AbortError' && active === controller) tip.value = error.message || '会话加载失败'
  } finally {
    if (active === controller) {
      active = undefined
      activeKey = ''
      loading.value = false
    }
  }
}

function scheduleSearch() {
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  const version = ++searchVersion
  active?.abort()
  active = undefined
  activeKey = ''
  loading.value = false
  searchTimer = window.setTimeout(() => {
    if (version === searchVersion) void load()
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
  void load()
}

async function toggleFlag(chat: any, kind: 'star' | 'pin') {
  const key = kind === 'star' ? 'isStarred' : 'isPinned'
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${chat.id}/${kind}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: !chat[key] }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.ok) throw new Error(data.message || '更新会话标记失败')
    await load()
  } catch (error: any) {
    tip.value = error.message || '更新会话标记失败'
  }
}

function stop() {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
  active?.abort()
  active = undefined
  activeKey = ''
  loading.value = false
}

function start() {
  stop()
  void load()
  timer = window.setInterval(() => void load(), 2500)
}

function visibility() {
  if (document.hidden) stop()
  else start()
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
