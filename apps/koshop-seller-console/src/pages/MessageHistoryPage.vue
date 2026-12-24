<template>
  <div class="page history-page">
    <header class="history-head">
      <div>
        <h1>历史会话</h1>
        <p>只读查看历史记录，不自动接入会话，也不会改变未读状态。</p>
      </div>
      <button type="button" @click="navigate('/messages')">返回接待</button>
    </header>

    <div class="history-filters">
      <input v-model="keyword" type="search" placeholder="搜索买家、最后消息或会话编号"
        aria-label="搜索历史会话" @input="scheduleSearch" />
      <select v-model="filter" aria-label="历史会话状态" @change="resetAndLoad">
        <option value="all">全部会话</option>
        <option value="closed">已关闭</option>
        <option value="starred">星标会话</option>
      </select>
      <select v-model="tab" aria-label="历史会话分类" @change="resetAndLoad">
        <option value="reception">全部分类</option>
        <option value="important">重要</option>
        <option value="trade">交易</option>
        <option value="shop">店铺</option>
        <option value="marketing">营销</option>
      </select>
    </div>

    <p v-if="tip" class="toast">{{ tip }}
      <button v-if="!items.length && !loading" type="button" @click="resetAndLoad">重新加载</button>
    </p>
    <div v-if="loading && !items.length" class="empty">正在加载历史会话…</div>
    <ConversationList v-if="items.length" :items="items" read-only />
    <div v-if="hasMore" class="load-more">
      <button type="button" :disabled="loading || loadingMore" @click="loadMore">
        {{ loadingMore ? '正在加载…' : '加载更多历史会话' }}
      </button>
    </div>
    <div v-if="truncated" class="truncated-note">
      本次已扫描 500 条记录。仍有更早记录时，可继续加载下一批。
    </div>
    <div v-if="!loading && !items.length && !tip" class="empty">没有匹配的历史会话</div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { navigate } from '../router'
import ConversationList from '../components/ConversationList.vue'
import { mergeHistoryConversations, validateHistoryPage } from '../utils/history-list.mjs'

const items = ref<any[]>([])
const keyword = ref('')
const filter = ref('all')
const tab = ref('reception')
const loading = ref(false)
const loadingMore = ref(false)
const hasMore = ref(false)
const truncated = ref(false)
const nextBeforeId = ref(0)
const tip = ref('')
let active: AbortController | undefined
let searchTimer: number | undefined

function clearHistoryView() {
  items.value = []
  nextBeforeId.value = 0
  hasMore.value = false
  truncated.value = false
}

async function load(reset = true) {
  active?.abort()
  const controller = new AbortController()
  active = controller
  if (reset) {
    clearHistoryView()
    loading.value = true
    loadingMore.value = false
  } else {
    loadingMore.value = true
  }

  const query = new URLSearchParams({
    history: '1',
    pageSize: '50',
    tab: tab.value,
    filter: filter.value,
  })
  if (keyword.value.trim()) query.set('keyword', keyword.value.trim())
  const beforeId = reset ? 0 : nextBeforeId.value
  if (beforeId > 0) query.set('before_id', String(beforeId))

  let timedOut = false
  let onAbort: () => void
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('历史会话请求已取消', 'AbortError'))
    controller.signal.addEventListener('abort', onAbort, { once: true })
  })
  const deadline = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 15000)

  try {
    const work = (async () => {
      const response = await fetch('/api/koshop-seller/messages/conversations?' + query, {
        signal: controller.signal,
      })
      // Authorization denial is known from the status. Do not keep old
      // private rows visible while a denial response body is stalled.
      const denied = !response.ok && [401, 403, 404].includes(response.status)
      if (denied || controller.signal.aborted || active !== controller) {
        void response.body?.cancel().catch(() => {})
        return {response,denied,data:{}}
      }
      return { response, denied, data: await response.json().catch(() => ({})) }
    })()
    const { response, denied, data } = await Promise.race([work, interrupted])
    if (controller.signal.aborted || active !== controller) return
    if (denied) {
      clearHistoryView()
      throw new Error('历史会话授权已变更，请重新加载。')
    }
    if (!response.ok || !data.ok) {
      throw new Error(data.message || '历史会话加载失败')
    }
    const verified = validateHistoryPage(data, beforeId)
    if (!verified) throw new Error('历史会话分页响应异常，请重试')

    items.value = reset
      ? mergeHistoryConversations([], verified.items)
      : mergeHistoryConversations(items.value, verified.items)
    hasMore.value = verified.hasMore
    truncated.value = verified.truncated
    nextBeforeId.value = verified.nextBeforeId
    tip.value = ''
  } catch (error: any) {
    if (active === controller && (timedOut || error?.name !== 'AbortError')) {
      tip.value = timedOut ? '历史会话加载超时，请重试' : (error.message || '历史会话加载失败')
    }
  } finally {
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort', onAbort!)
    if (active === controller) {
      active = undefined
      loading.value = false
      loadingMore.value = false
    }
  }
}

function scheduleSearch() {
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  active?.abort()
  active = undefined
  clearHistoryView()
  tip.value = ''
  loading.value = true
  loadingMore.value = false
  searchTimer = window.setTimeout(() => {
    searchTimer = undefined
    void load(true)
  }, 180)
}

function resetAndLoad() {
  if (searchTimer !== undefined) {
    clearTimeout(searchTimer)
    searchTimer = undefined
  }
  void load(true)
}

function loadMore() {
  if (searchTimer !== undefined || !hasMore.value || loading.value || loadingMore.value || nextBeforeId.value <= 0) return
  void load(false)
}

onMounted(() => void load(true))

onBeforeUnmount(() => {
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  active?.abort()
})
</script>

<style scoped>
.history-page{padding-bottom:24px}
.history-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.history-head h1{margin:0;color:#0f172a;font-size:20px;font-weight:700}
.history-head p{margin:5px 0 0;color:#64748b;font-size:12px;line-height:1.5}
.history-head button,.history-filters input,.history-filters select{min-height:38px;border:1px solid #e2e8f0;border-radius:9px;background:#fff;padding:8px 11px;color:#334155;font-size:13px}
.history-head button{white-space:nowrap}
.history-filters{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;margin-bottom:14px}
.history-filters input{min-width:0}
@media(max-width:560px){.history-filters{grid-template-columns:1fr 1fr}.history-filters input{grid-column:1/-1}.history-head h1{font-size:18px}}
</style>
