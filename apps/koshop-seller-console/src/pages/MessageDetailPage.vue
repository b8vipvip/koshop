<template>
  <div class="chat-page">
    <QuickRepliesPage v-if="quickPage" @close="quickPage=false" @select="selectQuick" />
    <template v-else>
      <TopBar :title="conversation.buyerName || '买家咨询'" :tag="conversation.orderStatus" back fallback="/messages" />
      <main class="message-stream">
        <p v-if="error" class="error">{{ error }}</p>
        <div v-for="(m,i) in messages" :key="m.id">
          <time v-if="i===0 || messages[i-1].createdAt!==m.createdAt">{{ formatBeijingDateTime(m.createdAt) }}</time>
          <MessageBubble :item="m" />
        </div>
      </main>

      <div v-if="picker" class="card-picker">
        <input v-if="picker==='products'" v-model="keyword" placeholder="搜索商品" @input="loadChoices" />
        <button v-for="x in choices" :key="x.id" @click="sendCard(x)">
          <b>{{ picker==='products' ? x.title : x.orderNo }}</b>
          <span>{{ picker==='products' ? '¥'+x.price : x.productTitle+' · ¥'+x.amount+' · '+x.statusText }}</span>
        </button>
        <p v-if="!choices.length && !error" class="empty">暂无可发送内容</p>
      </div>

      <QuickActionPanel v-if="more" @action="action" />
      <ChatComposer
        ref="composer"
        @openQuick="quickPage=true"
        @send="send"
        @upload="upload"
        @more="more=!more"
        @action="action"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, nextTick, watch } from 'vue'
import { route } from '../router'
import { formatBeijingDateTime } from '../utils/time'
import { createConversationLoader } from '../utils/conversation-loader.mjs'
import { resolveChatAction } from '../utils/chatActionPolicy.mjs'
import { compressImage, getVideoThumbnail, isImage, isVideo } from '../utils/chatMedia'
import TopBar from '../components/TopBar.vue'
import MessageBubble from '../components/MessageBubble.vue'
import ChatComposer from '../components/ChatComposer.vue'
import QuickActionPanel from '../components/QuickActionPanel.vue'
import QuickRepliesPage from '../components/QuickRepliesPage.vue'

const conversation = ref<any>({})
const messages = ref<any[]>([])
const error = ref('')
const more = ref(false)
const quickPage = ref(false)
const composer = ref<any>()
const conversationLoader = createConversationLoader()
const picker = ref('')
const choices = ref<any[]>([])
const keyword = ref('')
let timer: number | undefined
let lastRead: any
let choicesController: AbortController | undefined
let choicesSequence = 0

const selectQuick = (content: string) => {
  quickPage.value = false
  nextTick(() => composer.value?.replace(content))
}

function action(value: any) {
  const raw = Array.isArray(value) ? value[0] : value
  const target = resolveChatAction(raw)
  if (target === 'products') void openPicker('products')
  else if (target === 'orders') void openPicker('orders')
  else if (target === 'photo') composer.value?.openPhoto()
  else if (target === 'video') composer.value?.openVideo()
}

async function openPicker(kind: 'products' | 'orders') {
  picker.value = kind
  keyword.value = ''
  choices.value = []
  more.value = false
  await loadChoices()
}

async function loadChoices() {
  const id = route.value.chatId
  const kind = picker.value
  if (!id || !kind) return
  choicesController?.abort()
  const controller = new AbortController()
  choicesController = controller
  const sequence = ++choicesSequence
  const query = kind === 'products' && keyword.value.trim()
    ? '?keyword=' + encodeURIComponent(keyword.value.trim())
    : ''
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/${kind}${query}`, {
      signal: controller.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (controller.signal.aborted || sequence !== choicesSequence || route.value.chatId !== id || picker.value !== kind) return
    if (!response.ok || !data.ok) throw new Error(data.message || '列表加载失败')
    choices.value = data.items || []
    error.value = ''
  } catch (e: any) {
    if (e?.name !== 'AbortError' && sequence === choicesSequence && route.value.chatId === id) {
      error.value = e.message || '列表加载失败'
    }
  }
}

async function sendCard(item: any) {
  const id = route.value.chatId
  if (!id) return
  const product = picker.value === 'products'
  const payload = product
    ? {
        koshopType: 'product_card',
        productId: item.id,
        title: item.title,
        price: item.price,
        cover: item.cover,
        url: `/products/${item.id}`,
        text: `[商品] ${item.title}`,
      }
    : {
        koshopType: 'order_card',
        orderId: item.id,
        orderNo: item.orderNo,
        productTitle: item.productTitle,
        amount: item.amount,
        statusText: item.statusText,
        createdAt: item.createdAt,
        text: `[订单] ${item.orderNo}`,
      }

  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/cards`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.ok) throw new Error(data.message || '卡片发送失败')
    if (route.value.chatId === id) {
      picker.value = ''
      choices.value = []
      await load(true)
    }
  } catch (e: any) {
    if (route.value.chatId === id) error.value = e.message || '卡片发送失败'
  }
}

const nearBottom = () => document.documentElement.scrollHeight - innerHeight - scrollY < 160
const scrollBottom = () => nextTick(() => scrollTo(0, document.body.scrollHeight))

async function read(id: string, messageId: any) {
  if (messageId === undefined || messageId === lastRead) return
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/read`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
    })
    if (response.ok && route.value.chatId === id) lastRead = messageId
  } catch {}
}

async function load(force = false) {
  const id = route.value.chatId
  if (!id) return
  const shouldScroll = force || nearBottom()
  try {
    const result = await conversationLoader.load(id)
    if (!result || route.value.chatId !== id) return
    conversation.value = result.conversation
    messages.value = result.messages
    error.value = ''
    const latest = messages.value.at(-1)
    if (latest) void read(id, latest.id)
    if (shouldScroll) scrollBottom()
  } catch (e: any) {
    if (route.value.chatId === id) error.value = e.message || '消息加载失败'
  }
}

async function send(content: string, complete: (success: boolean) => void = () => {}) {
  const id = route.value.chatId
  if (!id) {
    complete(false)
    return
  }
  error.value = ''
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content }),
      signal: AbortSignal.timeout(15000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.ok) throw new Error(data.message || '发送失败')
    if (route.value.chatId === id) {
      complete(true)
      await load(true)
    } else complete(false)
  } catch (e: any) {
    complete(false)
    if (route.value.chatId === id) error.value = e.message || '发送失败，请稍后重试'
  }
}

async function upload(file: File, done: () => void) {
  let completed = false
  const finish = () => {
    if (completed) return
    completed = true
    done()
  }
  const id = route.value.chatId
  if (!id) {
    finish()
    return
  }

  try {
    const type = isVideo(file) ? 'video' : isImage(file) ? 'image' : ''
    if (!type) throw new Error('文件格式不支持')
    error.value = '正在上传...'
    const uploadFile = type === 'image' ? await compressImage(file) : file
    const thumbnail = type === 'video' ? await getVideoThumbnail(file) : null
    const form = new FormData()
    form.append('file', uploadFile, file.name)
    form.append('type', type)
    if (thumbnail) form.append('thumbnail', thumbnail, file.name + '.thumbnail.jpg')

    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/upload`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(60000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.ok) throw new Error(data.message || '上传失败')
    if (route.value.chatId === id) await load(true)
  } catch (e: any) {
    if (route.value.chatId === id) error.value = e.message || '上传失败'
  } finally {
    finish()
  }
}

function stop() {
  if (timer !== undefined) {
    clearInterval(timer)
    timer = undefined
  }
}

function start() {
  stop()
  if (!document.hidden) timer = window.setInterval(() => void load(), 2000)
}

function visibility() {
  if (document.hidden) {
    stop()
    conversationLoader.cancel()
    choicesController?.abort()
  } else {
    void load()
    start()
  }
}

function open() {
  stop()
  conversationLoader.cancel()
  choicesController?.abort()
  choicesSequence++
  picker.value = ''
  choices.value = []
  keyword.value = ''
  more.value = false
  quickPage.value = false
  conversation.value = {}
  messages.value = []
  lastRead = undefined
  void load(true)
  start()
}

watch(() => route.value.chatId, open)

onMounted(() => {
  open()
  document.addEventListener('visibilitychange', visibility)
})

onBeforeUnmount(() => {
  stop()
  conversationLoader.cancel()
  choicesController?.abort()
  choicesSequence++
  document.removeEventListener('visibilitychange', visibility)
})
</script>
