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
      <textarea ref="input" v-model="text" placeholder="输入消息" rows="1" @compositionstart="startComposition" @compositionend="finishComposition" @change="finishComposition" @keydown.enter.exact="handleEnter" @focus="closePanels" />
      <button type="button" @click="toggleEmoji"><Smile /></button>
      <button v-if="!text.trim()" type="button" :disabled="uploading" @click="toggleMore"><Plus /></button>
      <button v-else class="send" :disabled="sending || isComposing">发送</button>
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
const emit = defineEmits(['send', 'upload', 'action', 'openQuick', 'draftChange', 'compositionChange'])
const text = ref(props.draft || '')
let draftRevision=0
const sending = ref(false)
const isComposing=ref(false)
let compositionToken:symbol|null=null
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
let searchController:AbortController|undefined
function cancelSuggestionRead(){
  if(searchTimer!==undefined){clearTimeout(searchTimer);searchTimer=undefined}
  searchController?.abort()
}

watch(() => props.draft, value => {
  if (typeof value === 'string' && value !== text.value) text.value = value
})

watch(text, () => {draftRevision++}, { flush: 'sync' })
watch(text, value => emit('draftChange', value), { flush: 'sync' })

// IME Enter confirms a candidate rather than sending the current (possibly
// stale) v-model text. In particular Safari may report keyCode 229 even
// when isComposing is false. Never prevent the IME's own default action.
function startComposition(){
  if(compositionToken)return
  compositionToken=Symbol('draft-composition')
  isComposing.value=true
  emit('compositionChange',true,compositionToken)
}
function finishComposition(){
  const token=compositionToken
  if(!token)return
  compositionToken=null
  isComposing.value=false
  emit('compositionChange',false,token)
}
function handleEnter(event:KeyboardEvent){
  if(isComposing.value||event.isComposing||event.keyCode===229)return
  event.preventDefault()
  send()
}
function send() {
  const content = text.value.trim()
  const revision=draftRevision
  if (!content || sending.value || isComposing.value) return
  sending.value = true
  let completed = false
  emit('send', content, (success: boolean) => {
    if (completed) return
    completed = true
    sending.value = false
    if (success && !isComposing.value && draftRevision===revision && text.value.trim() === content) text.value = ''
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

async function readSuggestionResponse(response:Response,signal:AbortSignal){
  // Five maximum-sized escaped rows plus their IDs/revisions fit 64 KiB.
  const limit=64*1024
  const advertised=response.headers.get('content-length')
  const cancelBody=()=>{try{void response.body?.cancel().catch(()=>{})}catch{}}
  if(signal.aborted||(advertised!==null&&Number(advertised)>limit)){
    cancelBody();throw Error('快捷短语搜索响应无效')
  }
  if(!response.body)throw Error('快捷短语搜索响应为空')
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
  const cancel=()=>{try{void reader.cancel().catch(()=>{})}catch{}}
  signal.addEventListener('abort',cancel,{once:true})
  let total=0,raw='',completed=false
  try{
    while(true){
      const {done,value}=await reader.read()
      if(signal.aborted)throw new DOMException('快捷短语搜索已取消','AbortError')
      if(done)break
      total+=value.byteLength
      if(total>limit)throw Error('快捷短语搜索响应过大')
      raw+=decoder.decode(value,{stream:true})
    }
    raw+=decoder.decode();completed=true
    return JSON.parse(raw)
  }finally{
    signal.removeEventListener('abort',cancel)
    if(!completed)cancel()
    reader.releaseLock()
  }
}

watch(text, value => {
  if (value.trim()) more.value = false
  cancelSuggestionRead()
  const sequence = ++searchSequence
  const keyword = value.trim()
  // Old results cannot be selected while a different draft is being searched.
  suggestions.value = []
  if (!keyword || keyword.length>200) return
  searchTimer = window.setTimeout(async () => {
    searchTimer=undefined
    const controller=new AbortController()
    searchController=controller
    let onAbort:()=>void
    const interrupted=new Promise<never>((_,reject)=>{
      onAbort=()=>reject(new DOMException('快捷短语搜索已取消','AbortError'))
      controller.signal.addEventListener('abort',onAbort,{once:true})
    })
    const timeout=window.setTimeout(()=>controller.abort(),5000)
    try {
      const data=await Promise.race([(async()=>{
        const response=await fetch('/api/koshop-seller/quick-replies?limit=5&keyword='+encodeURIComponent(keyword),{
          signal:controller.signal
        })
        if(controller.signal.aborted||!response.ok){
          try{void response.body?.cancel().catch(()=>{})}catch{}
          throw Error('快捷短语搜索失败')
        }
        return readSuggestionResponse(response,controller.signal)
      })(),interrupted])
      if(sequence!==searchSequence||controller.signal.aborted)return
      if(data?.ok!==true||!Array.isArray(data.items)||data.items.length>5||
        data.items.some((row:any)=>!row||typeof row.id!=='string'||!row.id||row.id.length>128||typeof row.content!=='string'||!row.content.trim()||row.content.length>2000)||
        new Set(data.items.map((row:any)=>row.id)).size!==data.items.length)throw Error('快捷短语搜索响应无效')
      suggestions.value=data.items
    } catch {
      if (sequence === searchSequence) suggestions.value = []
    } finally {
      clearTimeout(timeout)
      controller.signal.removeEventListener('abort',onAbort!)
      if(searchController===controller)searchController=undefined
    }
  }, 180)
})

onBeforeUnmount(() => {
  finishComposition()
  searchSequence++
  cancelSuggestionRead()
  suggestions.value=[]
})

defineExpose({ replace, send, openPhoto, openVideo })
</script>

