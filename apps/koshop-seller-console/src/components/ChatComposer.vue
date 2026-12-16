<template>
  <div class="composer">
    <div class="shortcuts">
      <button type="button" @click="tool('照片')">相册</button>
    </div>
    <div v-if="suggestions.length" class="suggestions">
      <button v-for="q in suggestions" :key="q.id" @click="replace(q.content)">{{ q.content }}</button>
    </div>
    <div v-if="emoji" class="emoji-panel">
      <button v-for="e in emojis" @click="insert(e)">{{ e }}</button>
    </div>
    <div v-if="more" class="composer-tools">
      <button v-for="x in tools" :key="x[0]" @click="tool(x[0])">
        <component :is="x[1]" />
        <span>{{ x[0] }}</span>
      </button>
    </div>
    <form @submit.prevent="send">
      <button type="button" @click="$emit('openQuick')"><MessageSquare /></button>
      <textarea ref="input" v-model="text" placeholder="输入消息" rows="1" @keydown.enter.exact.prevent="send" @focus="closePanels" />
      <button type="button" @click="toggleEmoji"><Smile /></button>
      <button v-if="!text.trim()" type="button" :disabled="uploading" @click="toggleMore"><Plus /></button>
      <button v-else class="send" :disabled="sending">发送</button>
    </form>
    <input ref="camera" hidden type="file" accept="image/*" capture="environment" @change="upload" />
    <input ref="photo" hidden type="file" accept="image/*" @change="upload" />
    <input ref="video" hidden type="file" accept="video/*" @change="upload" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { MessageSquare, Smile, Plus, Camera, Image, ShoppingBag, ClipboardList, Video } from 'lucide-vue-next'

const props = defineProps<{ draft?: string }>()
const emit = defineEmits(['send', 'upload', 'action', 'openQuick', 'draftChange'])
const text = ref(props.draft || '')
const sending = ref(false)
const input = ref<HTMLTextAreaElement>()
const camera = ref<HTMLInputElement>()
const photo = ref<HTMLInputElement>()
const video = ref<HTMLInputElement>()
const emoji = ref(false)
const more = ref(false)
const uploading = ref(false)
const suggestions = ref<any[]>([])
const emojis = ['😀','😃','😄','😁','😆','😂','😊','😍','😘','😎','😭','😡','👍','👎','🙏','🎉','❤️']
const tools: any[] = [
  ['拍照', Camera],
  ['照片', Image],
  ['商品', ShoppingBag],
  ['订单', ClipboardList],
  ['视频', Video],
]
let searchTimer: number | undefined
let searchSequence = 0

watch(() => props.draft, value => {
  if (typeof value === 'string' && value !== text.value) text.value = value
})

watch(text, value => emit('draftChange', value), { flush: 'sync' })

function send() {
  const content = text.value.trim()
  if (!content || sending.value) return
  sending.value = true
  let completed = false
  emit('send', content, (success: boolean) => {
    if (completed) return
    completed = true
    sending.value = false
    if (success && text.value.trim() === content) text.value = ''
  })
}

function insert(value: string) {
  const element = input.value
  const position = element?.selectionStart ?? text.value.length
  text.value = text.value.slice(0, position) + value + text.value.slice(position)
  emoji.value = false
  more.value = false
  setTimeout(() => {
    element?.focus()
    element?.setSelectionRange(position + value.length, position + value.length)
  })
}

function replace(value: string) {
  text.value = value
  suggestions.value = []
  setTimeout(() => input.value?.focus())
}

function toggleEmoji() {
  emoji.value = !emoji.value
  if (emoji.value) more.value = false
}

function toggleMore() {
  more.value = !more.value
  if (more.value) emoji.value = false
}

function closePanels() {
  emoji.value = false
  more.value = false
}

function tool(value: string) {
  more.value = false
  emoji.value = false
  if (value === '拍照') camera.value?.click()
  else if (value === '照片') photo.value?.click()
  else if (value === '视频') video.value?.click()
  else emit('action', value)
}

function openPhoto() {
  photo.value?.click()
}

function openVideo() {
  video.value?.click()
}

async function upload(event: Event) {
  const element = event.target as HTMLInputElement
  const file = element.files?.[0]
  emoji.value = false
  more.value = false
  if (!file) return
  uploading.value = true
  emit('upload', file, () => { uploading.value = false })
  element.value = ''
}

watch(text, value => {
  if (value.trim()) more.value = false
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  const sequence = ++searchSequence
  const keyword = value.trim()
  if (!keyword) {
    suggestions.value = []
    return
  }
  searchTimer = window.setTimeout(async () => {
    try {
      const response = await fetch('/api/koshop-seller/quick-replies?keyword=' + encodeURIComponent(keyword), {
        signal: AbortSignal.timeout(5000),
      })
      const data = await response.json().catch(() => ({}))
      if (sequence !== searchSequence) return
      if (!response.ok || !data.ok) throw new Error(data.message || '快捷短语搜索失败')
      suggestions.value = (data.items || []).slice(0, 5)
    } catch {
      if (sequence === searchSequence) suggestions.value = []
    }
  }, 180)
})

onBeforeUnmount(() => {
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  searchSequence++
})

defineExpose({ replace, send, openPhoto, openVideo })
</script>
