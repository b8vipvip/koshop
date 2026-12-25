<template>
  <Teleport to="body">
    <div v-if="open" class="koshop-chat-overlay fixed inset-0 z-[100] flex items-end justify-center bg-black/30 lg:items-center lg:p-6">
      <section :style="{ height: chatViewportHeight }" class="koshop-chat-panel flex w-full flex-col overflow-hidden bg-[#f3f5f7] text-[15px] text-slate-900 lg:max-h-[90vh] lg:max-w-[460px] lg:rounded-3xl">
        <header class="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <button class="flex h-10 w-10 items-center justify-center text-4xl leading-none" @click="close">‹</button>
          <div class="min-w-0 flex-1">
            <b class="block text-[17px] leading-5">一家卡券充值店</b>
            <p class="mt-0.5 text-xs font-medium text-orange-500">真实体验分5.0 ★★★★★</p>
          </div>
          <button class="rounded-full border border-slate-300 px-4 py-1.5 text-[15px]" @click="goShop">店铺</button>
          <button class="flex h-10 w-10 items-center justify-center text-xl font-bold" @click="soon">•••</button>
        </header>

        <main ref="list" class="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <p class="text-center text-sm text-gray-400">{{ status }}</p>
          <button v-if="hasOlderMessages" type="button" class="mx-auto block rounded-lg bg-white px-3 py-2 text-sm text-slate-600 disabled:opacity-50" :disabled="loadingOlderMessages" @click="loadOlderMessages">{{ loadingOlderMessages ? '正在加载…' : '加载更早消息' }}</button>

          <div class="rounded-xl bg-white/80 p-3.5 text-[15px] leading-6 text-gray-700">
            欢迎您光临本店<br>
            欢迎光临，请问有什么可以帮您！
          </div>

          <div
            v-for="message in messages"
            :key="message.id"
            class="flex gap-2.5"
            :class="message.sender === 'buyer' ? 'flex-row-reverse' : ''"
          >
            <div
              class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[15px] font-bold"
              :class="message.sender === 'buyer' ? 'bg-orange-100 text-orange-700' : 'bg-amber-100 text-amber-700'"
            >
              {{ message.sender === 'buyer' ? buyerInitial : '客' }}
            </div>

            <div class="max-w-[76%]">
              <p
                class="mb-1 text-sm text-gray-500"
                :class="message.sender === 'buyer' ? 'text-right' : ''"
              >
                {{ message.sender === 'buyer' ? buyerName : '店铺客服' }}
              </p>

              <div
                class="rounded-2xl px-3.5 py-2.5 text-[15px] leading-6 shadow-sm"
                :class="message.sender === 'buyer' ? 'koshop-buyer-bubble bg-orange-500 text-white' : 'koshop-seller-bubble bg-white text-slate-900'"
              >
                <a v-if="message.type==='image' && safePublicChatMediaURL(message.url)" :href="safePublicChatMediaURL(message.url)" target="_blank" rel="noopener noreferrer">
                  <img :src="safePublicChatMediaURL(message.thumbnailUrl) || safePublicChatMediaURL(message.url)" class="max-h-60 max-w-full rounded-lg" alt="图片">
                </a>
                <video v-else-if="message.type==='video' && safePublicChatMediaURL(message.url)" :src="safePublicChatMediaURL(message.url)" :poster="safePublicChatMediaURL(message.thumbnailUrl)||undefined" controls preload="metadata" class="max-w-full rounded-lg"></video>
                <a v-else-if="message.type==='file' && safePublicChatMediaURL(message.url)" :href="safePublicChatMediaURL(message.url)" target="_blank" rel="noopener noreferrer">📎 {{message.fileName||message.content}}</a>
                <span v-else-if="['image','video','file'].includes(message.type??'')">{{message.fileName||message.content||'附件'}} · 地址不可用</span>
                <div v-else-if="message.type==='product_card'" class="text-left"><img v-if="safePublicChatMediaURL(message.card?.cover)" :src="safePublicChatMediaURL(message.card?.cover)" class="mb-2 max-h-32 rounded"><b>{{message.card?.title}}</b><p>¥{{message.card?.price}}</p><button class="underline" @click="openCard(message.card?.url)" v-if="message.card?.url">查看商品</button></div><div v-else-if="message.type==='order_card'" class="text-left"><b>订单 {{message.card?.orderNo}}</b><p>{{message.card?.productTitle}}</p><p>¥{{message.card?.amount}} · {{message.card?.statusText}}</p><p>{{message.card?.createdAt}}</p><button class="underline" @click="openOrder(message.card)" v-if="message.card?.orderNo">查看订单</button></div><template v-else>{{ message.content }}</template>
              </div>
              <p v-if="message.sender === 'buyer'" class="mt-1 text-right text-xs text-gray-400">{{ message.readText || (message.read ? '已读' : '未读') }}</p>
            </div>
          </div>
        </main>

        <footer class="border-t border-slate-300 bg-white px-3 py-2 pb-[max(10px,env(safe-area-inset-bottom))]">
          <div v-if="uncertainTextSessionNotice" role="alert" class="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
            <p>{{ uncertainTextSessionNotice }}</p>
            <button type="button" class="mt-1 font-medium underline" @click="confirmUncertainTextRetry">我已核对，允许重新发送</button>
          </div>
          <div class="mb-2 flex gap-3 overflow-x-auto whitespace-nowrap text-sm">
            <button v-for="x in ['评价客服','猜你喜欢','店铺上新']" :key="x" class="rounded-md bg-white px-1 py-1" @click="soon">{{x}}</button>
          </div>

          <div v-if="emoji" class="mb-2 rounded-xl bg-white p-3 shadow-[0_-2px_12px_rgba(0,0,0,.06)]">
            <div class="grid grid-cols-8 gap-2">
              <button
                v-for="e in emojis"
                :key="e"
                type="button"
                class="flex h-10 items-center justify-center rounded-lg bg-slate-100 text-xl"
                @click="appendEmoji(e)"
              >
                {{e}}
              </button>
            </div>
          </div>

          <div v-if="picker" class="mb-2 max-h-72 overflow-y-auto rounded-xl bg-white p-3 shadow"><b>{{picker==='products'?'选择商品':'选择订单'}}</b><button v-for="x in choices" :key="x.id" class="mt-2 block w-full rounded-lg bg-slate-100 p-3 text-left" @click="sendCard(x)" :disabled="sendingCard || (picker==='orders' && x.amount == null)"><b>{{picker==='products'?x.title:x.orderNo}}</b><p>{{picker==='products'?'¥'+x.price:(x.productTitle+' · '+(x.amount == null ? '金额暂不可用' : '¥'+x.amount)+' · '+x.statusText)}}</p></button><p v-if="picker==='orders' && choices.length===0" class="mt-2 text-sm text-slate-500">{{nextOrderPickerPage===null?'暂无可发送的订单':'当前页没有可发送的订单，可继续加载下一页'}}</p><button v-if="picker==='orders' && nextOrderPickerPage!==null" type="button" :disabled="loadingOrderPickerPage || sendingCard" class="mt-2 w-full rounded-lg bg-slate-100 p-2 text-sm" @click="loadMoreOrderChoices">{{ loadingOrderPickerPage?'加载中…':'加载更多订单' }}</button></div>

          <div v-if="more" class="mb-2 rounded-xl bg-white p-3 shadow-[0_-2px_12px_rgba(0,0,0,.06)]">
            <div class="grid grid-cols-4 gap-3 text-center">
              <button
                v-for="x in tools"
                :key="x.name"
                type="button"
                class="flex flex-col items-center gap-1 rounded-xl bg-slate-100 px-2 py-3 text-sm text-slate-700"
                @click="tool(x.name)"
              >
                <span class="text-2xl">{{ x.icon }}</span>
                <span>{{ x.name }}</span>
              </button>
            </div>
          </div>

          <form class="grid grid-cols-[46px_minmax(0,1fr)_46px_56px] items-center gap-2" @submit.prevent="send">
            <button
              type="button"
              class="koshop-chat-icon-btn flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-2xl"
              @click="soon"
            >
              🎙
            </button>

            <input
              ref="chatInput"
              :key="chatInputGeneration"
              :value="draft"
              @focus="closePanels"
              @input="onDraftInput"
              @compositionstart="onCompositionStart"
              @compositionend="onCompositionEnd"
              class="koshop-chat-input h-11 min-w-0 rounded-xl bg-gray-100 px-3 text-[15px] outline-none"
              placeholder="输入消息"
            >

            <button
              type="button"
              class="koshop-chat-icon-btn flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-2xl"
              @click="emoji=!emoji;more=false"
            >
              😊
            </button>

            <button
              v-if="hasDraft"
              type="submit"
              :disabled="sending"
              class="koshop-chat-send h-11 rounded-xl bg-orange-500 px-3 text-[15px] font-bold text-white"
            >
              {{ sending ? '发送中' : '发送' }}
            </button>

            <button
              v-else
              type="button"
              class="koshop-chat-plus koshop-chat-icon-btn flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-3xl leading-none"
              @click="more=!more;emoji=false"
            >
              ＋
            </button>
          </form>

          <input ref="camera" hidden type="file" accept="image/*" capture="environment" @change="upload($event,'image')">
          <input ref="image" hidden type="file" accept="image/jpeg,image/png,image/gif,image/webp" @change="upload($event,'image')">
          <input ref="video" hidden type="file" accept="video/mp4,video/webm,video/quicktime" @change="upload($event,'video')">
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useUserAuthStore } from '../stores/userAuth'
import { compressImage, getVideoThumbnail } from '../utils/chatMedia'
import { sha256PublicChatFile } from '../utils/publicChatFileHash.mjs'
import { safePublicChatMediaURL } from '../utils/publicChatMediaURL.mjs'
import { publicChatOrderRoute, publicChatProductRoute } from '../utils/publicChatCardRoute.mjs'
import { publicChatSessionKey } from '../utils/publicChatSession.mjs'
import { listPublicChatRetryWarnings, recordPublicChatRetryWarning, clearObservedPublicChatRetryWarnings, publicChatRetryWarningPrefix } from '../utils/publicChatRetryWarning.mjs'
import { clearPendingPublicChatRequestAtomic, getPendingPublicChatRequestAtomic, listPendingPublicChatRequestsAtomic } from '../utils/publicChatIdempotency.mjs'
import { mergePublicChatMessages, validatePublicChatPage } from '../utils/publicChatMessages.mjs'

type Message = {
  card?: any
  id: number | string
  sender: 'buyer' | 'seller'
  type?: string
  content: string
  url?: string
  thumbnailUrl?: string
  fileName?: string
  read?: boolean
  readText?: string
}

const apiBase = import.meta.env.VITE_PUBLIC_CHAT_API_URL || 'https://kefu.cn12.vip/index.php/chn/koshopchat/public'
const auth = useUserAuthStore()
const router = useRouter()

const open = ref(false)
const more = ref(false)
const emoji = ref(false)
const draft = ref('')
let draftRevision=0
let confirmedDraftRevision=-1
type TextDraftOwner={key:string;requestId:string;revision:number;content:string;identity:string;token:unknown;id:number;hash:string}
let pendingTextDraftOwner:TextDraftOwner|null=null
const isComposing = ref(false)
const chatInputGeneration=ref(0)
const chatInput=ref<HTMLInputElement>()
let compositionBaseline:string|null=null
let deferredTextReceipt:TextDraftOwner|null=null
const compositionReceiptNotice='发送已确认，输入法尚在编辑；结束输入后将继续核对草稿，未自动重发。'
const chatViewportHeight = ref('100dvh')
const messages = ref<Message[]>([])
const status = ref('正在连接店铺客服…')
const uncertainTextSessionNotice = ref('')
const uncertainTextWarning = '原会话已失效或切换，上一条发送结果无法确认。请核对是否已发送后再继续。'
const warningStorageUnavailable = '无法检查历史发送状态，请允许本站存储后再重试。'
let observedRetryWarnings: string[] = []
let observedRetryScope = ''
const memoryOnlyRetryWarnings = new Set<string>()
function refreshUncertainTextNotice() {
  if(accountIdentityPending()){
    observedRetryScope=''
    observedRetryWarnings=[]
    uncertainTextSessionNotice.value=''
    return false
  }
  const scope = sessionStorageKey()
  if (scope !== observedRetryScope) observedRetryWarnings = []
  observedRetryScope = scope
  try {
    observedRetryWarnings = listPublicChatRetryWarnings(sessionStorageForIdentity(), scope)
    uncertainTextSessionNotice.value = observedRetryWarnings.length || memoryOnlyRetryWarnings.has(sessionStorageKey()) ? uncertainTextWarning : ''
    return true
  } catch {
    uncertainTextSessionNotice.value = memoryOnlyRetryWarnings.has(sessionStorageKey()) ? uncertainTextWarning : warningStorageUnavailable
    return false
  }
}
function markUncertainTextSession() {
  if(accountIdentityPending()){status.value=awaitingAccountIdentity;return}
  // Store only an opaque marker in the existing per-identity storage scope.
  // No message text, account token or session hash is copied into the marker.
  try {
    recordPublicChatRetryWarning(sessionStorageForIdentity(), sessionStorageKey(), crypto.randomUUID())
  } catch {
    memoryOnlyRetryWarnings.add(sessionStorageKey())
  }
  refreshUncertainTextNotice()
  status.value = uncertainTextSessionNotice.value
}
function confirmUncertainTextRetry() {
  if(accountIdentityPending()){status.value=awaitingAccountIdentity;return}
  // Acknowledgement never sends and only removes markers already presented.
  // A marker from another tab created in the meantime remains outstanding.
  if (observedRetryScope !== sessionStorageKey()) {
    refreshUncertainTextNotice()
    status.value = uncertainTextSessionNotice.value
    return
  }
  try {
    clearObservedPublicChatRetryWarnings(sessionStorageForIdentity(), sessionStorageKey(), observedRetryWarnings)
    memoryOnlyRetryWarnings.delete(sessionStorageKey())
  } catch {
    status.value = warningStorageUnavailable
    return
  }
  refreshUncertainTextNotice()
  status.value = uncertainTextSessionNotice.value || '已允许重新发送，请主动点击发送。'
}
function onRetryWarningStorage(event: StorageEvent) {
  if(accountIdentityPending())return
  if (event.key === null || event.key.startsWith(publicChatRetryWarningPrefix(sessionStorageKey()))) refreshUncertainTextNotice()
}
const sending = ref(false)
const sendingCard = ref(false)
const sendingUpload = ref(false)
let textSendGeneration=0
let cardSendGeneration=0
let mediaSendGeneration=0
function invalidateSendOperations(){
  textSendGeneration++;cardSendGeneration++;mediaSendGeneration++
  sending.value=false;sendingCard.value=false;sendingUpload.value=false
}
const hasOlderMessages = ref(false)
const loadingOlderMessages = ref(false)
const list = ref<HTMLElement | null>(null)

const context = ref<any>({}); const choices=ref<any[]>([]); const picker=ref('')
let pickerGeneration=0
const nextOrderPickerPage=ref<number|null>(null)
const loadingOrderPickerPage=ref(false)
function resetPicker(){
  pickerGeneration++
  choices.value=[]
  picker.value=''
  nextOrderPickerPage.value=null
  loadingOrderPickerPage.value=false
}
const baseTools = [
  { name: '拍照', icon: '📷' },
  { name: '照片', icon: '🖼️' },
  { name: '语音', icon: '🎤' },
  { name: '商品', icon: '🛍️' },
  { name: '订单', icon: '📋' },
  { name: '打款', icon: '💴' },
  { name: '视频', icon: '🎬' },
  { name: '文件', icon: '📁' }
]

// Context's bounded order summary is only a hint, not permission to
// open the picker: an empty/sparse first page or transient context failure
// must not hide the paginated lookup. The server still verifies the
// current buyer identity and ownership for every requested page/card.
const canOpenOrderPicker=computed(()=>Boolean(currentUserId()))
const tools=computed(()=>baseTools.filter(x=>x.name!=='商品'||context.value.product).filter(x=>x.name!=='订单'||canOpenOrderPicker.value))
const emojis = ['😀','😃','😄','😁','😆','😂','😊','😍','😘','😎','😭','😡','👍','👎','🙏','🎉','❤️']

const camera = ref<HTMLInputElement>()
const image = ref<HTMLInputElement>()
const video = ref<HTMLInputElement>()
// The token may be restored before a trustworthy profile ID is available.
// That state is not anonymous; never load or save a guest chat underneath it.
const currentUserId = () => {
  if (!auth.isAuthenticated) return ''
  const raw = auth.user?.id
  const id = typeof raw==='number' && Number.isSafeInteger(raw) && raw>0 ? String(raw) : typeof raw==='string' ? raw : ''
  return /^[1-9][0-9]*$/.test(id) && id.length<=20 && (id.length<20 || id<='18446744073709551615') ? id : ''
}
const accountIdentityPending = () => auth.isAuthenticated && !currentUserId()
const awaitingAccountIdentity = '登录身份尚未确认，请稍后重试'
const identityKey = computed(() => accountIdentityPending() ? 'unverified' : currentUserId() ? `user:${currentUserId()}` : 'guest')
const sessionStorageKey = () => publicChatSessionKey(currentUserId())
const sessionStorageForIdentity = () => currentUserId() ? localStorage : sessionStorage
// Session IDs are used as request and durable idempotency keys. Do not coerce
// fractions, objects or out-of-range integers into another conversation.
function normalizePublicChatSession(value: any): { id: number; hash: string } | null {
  if (!value || typeof value!=='object' || Array.isArray(value)) return null
  const rawId=value.id
  const id=typeof rawId==='number'?rawId:typeof rawId==='string'&&String(Number(rawId))===rawId?Number(rawId):NaN
  if (!Number.isSafeInteger(id)||id<=0||typeof value.hash!=='string'||value.hash.length<1||value.hash.length>128||/[^\x21-\x7e]/.test(value.hash)||value.hash.includes(',')) return null
  return { id, hash:value.hash }
}
const readSession = () => {
  if(accountIdentityPending())return null
  try {
    const saved = sessionStorageForIdentity().getItem(sessionStorageKey())
    const parsed = saved ? JSON.parse(saved) : null
    return normalizePublicChatSession(parsed)
  } catch {
    return null
  }
}
const saveSession = () => {
  if (accountIdentityPending()||hasRejectedChatScope()||!session.value) return
  try { sessionStorageForIdentity().setItem(sessionStorageKey(), JSON.stringify(session.value)) } catch {}
}
const clearSession = () => {
  if(accountIdentityPending())return
  try { sessionStorageForIdentity().removeItem(sessionStorageKey()) } catch {}
}
const session = ref<{ id: number; hash: string } | null>(readSession())
refreshUncertainTextNotice()
const timer = ref<number>()
let messageCursor = 0
// Only a fetched latest/older page owns the backward pagination boundary.
let olderMessageCursor: number | null = null
let messagesLoaded = false
let messageLoadOwner: symbol | null = null
let olderLoadOwner: symbol | null = null
function resetHistoryRequests(){
  messageLoadOwner=null
  olderLoadOwner=null
  loadingOlderMessages.value=false
}
let identityController = new AbortController()
let previousBodyOverflow: string | null = null
const chatIdentityMismatchText='当前登录身份与客服会话不匹配，请重新登录后重试。'
let rejectedChatScope: {identity:string;id:number;hash:string}|null=null
type BuyerVerificationScope = {controller:AbortController;identity:string;token:string;id:number;hash:string}
let verifiedBuyerScope:BuyerVerificationScope|null=null
let buyerVerificationFlight:{scope:BuyerVerificationScope;promise:Promise<void>}|null=null
function buyerVerificationScopeCurrent(scope:BuyerVerificationScope){
  return auth.isAuthenticated&&!accountIdentityPending()&&scope.controller===identityController
    &&!scope.controller.signal.aborted&&scope.identity===identityKey.value&&scope.token===auth.token
    &&scope.id===session.value?.id&&scope.hash===session.value?.hash
}
function hasVerifiedBuyerScope(){
  return Boolean(verifiedBuyerScope&&buyerVerificationScopeCurrent(verifiedBuyerScope))
}
async function ensureVerifiedBuyerScope():Promise<void>{
  if(!auth.isAuthenticated)return
  if(accountIdentityPending()||!session.value||!auth.token)throw Object.assign(new Error(awaitingAccountIdentity),{status:503})
  if(hasVerifiedBuyerScope())return
  if(buyerVerificationFlight&&buyerVerificationScopeCurrent(buyerVerificationFlight.scope))return buyerVerificationFlight.promise
  const scope:BuyerVerificationScope={controller:identityController,identity:identityKey.value,token:auth.token,id:session.value.id,hash:session.value.hash}
  const expected=currentUserId()
  const promise=(async()=>{
    const data=await request('context?identity_only=1',{headers:{'X-Koshop-Expected-Buyer-Id':expected}})
    if(!buyerVerificationScopeCurrent(scope))throw new DOMException('身份已切换','AbortError')
    if(data.identityVerified!==true||typeof data.buyer?.id!=='string')
      throw Object.assign(new Error('客服身份验证暂不可用，请稍后重试。'),{status:503})
    if(data.buyer.id!==expected){
      rejectCurrentChatIdentity()
      throw new DOMException('身份已切换','AbortError')
    }
    verifiedBuyerScope=scope
    if(hasRejectedChatScope())rejectedChatScope=null
  })()
  buyerVerificationFlight={scope,promise}
  try{await promise}finally{if(buyerVerificationFlight?.promise===promise)buyerVerificationFlight=null}
}
function hasRejectedChatScope(){
  return Boolean(rejectedChatScope && rejectedChatScope.identity===identityKey.value
    && rejectedChatScope.id===session.value?.id && rejectedChatScope.hash===session.value?.hash)
}
function rejectCurrentChatIdentity(){
  const active=session.value
  if(!active)return
  rejectedChatScope={identity:identityKey.value,id:active.id,hash:active.hash}
  verifiedBuyerScope=null
  buyerVerificationFlight=null
  // The server has expressly refused this verified account/chat pairing.
  // Hide local details and abort obsolete reads, but keep durable session
  // and pending tokens; an inconclusive send cannot be silently retried.
  invalidateSendOperations()
  resetHistoryRequests()
  resetPicker()
  stopPolling()
  identityController.abort()
  identityController=new AbortController()
  context.value={}
  messages.value=[]
  messageCursor=0
  olderMessageCursor=null
  messagesLoaded=false
  hasOlderMessages.value=false
  status.value=chatIdentityMismatchText
}

// Capture before any asynchronous preparation. Request-level abort alone
// cannot protect a send that starts after the account or chat has changed.
function captureChatOperation(requireSameSession = false) {
  const controller = identityController
  const identity = identityKey.value
  const token = auth.token
  const owner = session.value
  return () => !accountIdentityPending() && controller === identityController && !controller.signal.aborted
    && identity === identityKey.value && token===auth.token
    && (!requireSameSession || (owner?.id === session.value?.id && owner?.hash === session.value?.hash))
}

const buyerName = computed(() => auth.isAuthenticated ? (auth.user?.nickname || auth.user?.email || `买家 ${auth.user?.id}`) : '访客')
const buyerInitial = computed(() => buyerName.value.slice(0, 1))
const hasDraft = computed(() => draft.value.trim().length > 0)

const updateChatViewportHeight = () => {
  chatViewportHeight.value = `${window.visualViewport?.height || window.innerHeight}px`
}

const addViewportListeners = () => {
  updateChatViewportHeight()
  window.addEventListener('resize', updateChatViewportHeight)
  window.addEventListener('orientationchange', updateChatViewportHeight)
  window.visualViewport?.addEventListener('resize', updateChatViewportHeight)
}

const removeViewportListeners = () => {
  window.removeEventListener('resize', updateChatViewportHeight)
  window.removeEventListener('orientationchange', updateChatViewportHeight)
  window.visualViewport?.removeEventListener('resize', updateChatViewportHeight)
}

const closePanels = () => {
  emoji.value = false
  more.value = false
}

const ownsChatInput=(event:Event)=>typeof HTMLInputElement==='undefined'||event.target===chatInput.value
const onCompositionStart = (event?:CompositionEvent) => {
  if(event&&!ownsChatInput(event)||isComposing.value)return
  compositionBaseline=draft.value
  isComposing.value=true
}
const onDraftInput = (event: Event) => {
  if(!ownsChatInput(event))return
  const value=(event.target as HTMLInputElement).value
  // Ignore a late composition input after close or identity reset. Intermediate
  // candidate changes are not committed draft revisions.
  if((event as InputEvent).isComposing&&!isComposing.value)return
  if(value!==draft.value&&!isComposing.value)draftRevision++
  draft.value=value
  if (hasDraft.value) more.value = false
}
const onCompositionEnd = (event: CompositionEvent) => {
  if(!ownsChatInput(event)||!isComposing.value||compositionBaseline===null)return
  const value=(event.target as HTMLInputElement).value
  if(value!==compositionBaseline)draftRevision++
  draft.value=value
  compositionBaseline=null
  isComposing.value=false
  if (hasDraft.value) more.value = false
  // Ask the normal status sweep to retire the exact retained ID, not a new
  // physical send. Native input events finish before the async reply commits.
  if(deferredTextReceipt&&textDraftOwnerFor(deferredTextReceipt)===deferredTextReceipt)void reconcilePendingRequests()
}

const appendEmoji = (value: string) => {
  if(isComposing.value)return
  draftRevision++
  draft.value += value
  emoji.value = false
  more.value = false
}

// A successful HTTP response alone does not prove a message was committed.
// Keep the pending request ID until the API returns its explicit success and
// a structurally valid buyer message (including status reconciliation).
function isCommittedBuyerMessage(message: any, kind?: string, expected?: any) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false
  const id = message.id
  const validId = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id))
  if(!validId||message.sender!=='buyer'||typeof message.content!=='string'||!['text','image','video','product_card','order_card'].includes(message.type))return false
  if(kind===undefined)return true
  if(kind==='text')return message.type==='text'&&(!expected||message.content===expected.content)
  if(kind==='card'){
    if(!['product_card','order_card'].includes(message.type)||!message.card||typeof message.card!=='object'||Array.isArray(message.card)||message.card.koshopType!==message.type)return false
    const key=message.type==='product_card'?'productId':'orderId'
    const exactId=(value:any)=>typeof value==='string'&&value?value:Number.isSafeInteger(value)&&value>0?String(value):''
    const id=exactId(message.card[key])
    return Boolean(id)&&(!expected||expected.koshopType===message.type&&id===exactId(expected[key]))
  }
  if(kind==='media'){
    if(!['image','video'].includes(message.type)||!safePublicChatMediaURL(message.url)||typeof message.fileName!=='string'||!message.fileName||!Number.isSafeInteger(message.size)||message.size<=0)return false
    return !expected||message.type===expected.type&&message.size===expected.size&&(!expected.fileName||message.fileName===expected.fileName)
  }
  return false
}

const request = async (action: string, options: RequestInit = {}, expected?: any, budgetMs?: number) => {
  if(accountIdentityPending())throw Object.assign(new Error(awaitingAccountIdentity),{status:503})
  const controller = identityController
  const isCurrent = captureChatOperation(true)
  const s = session.value
  const url = new URL(`${apiBase}/${action}`)
  const operation = action.split('?', 1)[0] ?? ''
  if(hasRejectedChatScope()&&operation!=='context')throw Object.assign(new Error(chatIdentityMismatchText),{status:403,code:'CHAT_IDENTITY_MISMATCH'})
  if(auth.isAuthenticated&&operation!=='start'&&action!=='context?identity_only=1'&&!hasVerifiedBuyerScope()){
    await ensureVerifiedBuyerScope()
    if(!isCurrent())throw new DOMException('身份已切换','AbortError')
  }
  const defaultTimeoutMs = operation === 'upload' ? 90000 : operation === 'send-status' ? 5000 : 15000
  const timeoutMs = budgetMs===undefined?defaultTimeoutMs:Math.max(1,Math.min(defaultTimeoutMs,Math.floor(budgetMs)))
  const requestController = new AbortController()
  const abortOnIdentityChange = () => requestController.abort()
  let timedOut = false
  if (controller.signal.aborted) abortOnIdentityChange()
  else controller.signal.addEventListener('abort', abortOnIdentityChange, { once: true })
  const timeout = window.setTimeout(() => {
    timedOut = true
    requestController.abort()
  }, timeoutMs)

  const headers = new Headers(options.headers)
  if(['send','send-card','upload'].includes(operation))headers.set('X-Koshop-Chat-Pending-Protocol','2')
  else headers.delete('X-Koshop-Chat-Pending-Protocol')
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type','application/json')
  if (auth.isAuthenticated && auth.token && !headers.has('Authorization')) headers.set('Authorization',`Bearer ${auth.token}`)
  // The chat session credential is separate from the account Authorization.
  // Never include it in an access URL or forward it through a redirect.
  url.searchParams.delete('hash')
  if(s && operation!=='start'){
    url.searchParams.set('id',String(s.id))
    headers.set('X-Koshop-Chat-Session',s.hash)
  }else headers.delete('X-Koshop-Chat-Session')

  try {
    const r = await fetch(url, {
      ...options,
      // Start is a mutating authenticated request too, never follow redirects.
      redirect:'error',
      signal: requestController.signal,
      headers
    })
    const data = await r.json().catch(() => null)
    if (!isCurrent()) throw new DOMException('身份已切换', 'AbortError')
    if (timedOut) throw new DOMException('Request timed out','TimeoutError')

    const envelope = data && typeof data === 'object' && !Array.isArray(data)
    if (r.status===403&&envelope&&data.code==='CHAT_IDENTITY_MISMATCH') rejectCurrentChatIdentity()
    if (!r.ok || !envelope || data.ok !== true) {
      const error: any = new Error(envelope && typeof data.message === 'string' && data.message
        ? data.message : (r.ok ? '客服接口返回异常' : '客服连接失败'))
      error.status = r.status
      throw error
    }
    const kind = operation==='send'?'text':operation==='upload'?'media':operation==='send-card'?'card':operation==='send-status'&&data.status==='committed'?url.searchParams.get('kind')??'invalid':undefined
    if (kind!==undefined && !isCommittedBuyerMessage(data.message,kind,expected)) {
      const error: any = new Error('发送结果尚未确认，请稍后重试')
      error.status = r.status
      throw error
    }
    return data
  } catch (error: any) {
    if (!isCurrent()) throw new DOMException('身份已切换', 'AbortError')
    if (timedOut) {
      const timeoutError = Object.assign(new Error('客服接口响应超时，请稍后重试'), { status: 504 })
      console.warn('[KoshopChat]', action, { status: 504 })
      throw timeoutError
    }
    if (error?.name !== 'AbortError') console.warn('[KoshopChat]', action, { status: error?.status || 0 })
    throw error
  } finally {
    window.clearTimeout(timeout)
    controller.signal.removeEventListener('abort', abortOnIdentityChange)
  }
}

function pendingStorage() {
  try { return window.localStorage } catch {
    const unavailable = () => { throw new Error('localStorage is unavailable') }
    return { get length() { return unavailable() }, key: unavailable, getItem: unavailable, setItem: unavailable, removeItem: unavailable }
  }
}

async function pendingRequest(kind: 'text' | 'card' | 'media', payload: unknown, canAllocate:()=>boolean=()=>true, exactRetry?:{key:string;requestId:string}) {
  if(accountIdentityPending())throw new Error(awaitingAccountIdentity)
  if(hasRejectedChatScope())throw new Error(chatIdentityMismatchText)
  if (!session.value) throw new Error('客服连接失败，请稍后重试')
  const chatId=session.value.id
  const sameSession=captureChatOperation(true)
  const isCurrent=()=>sameSession()&&canAllocate()
  const signal=identityController.signal
  if(auth.isAuthenticated&&!hasVerifiedBuyerScope()){
    await ensureVerifiedBuyerScope()
    if(!isCurrent())throw new DOMException('身份已切换','AbortError')
  }
  try {
    const changedReceipt=()=>Object.assign(new Error('上一条发送凭证已经变更，请先确认原发送结果；本次未发送。'),{
      code:'IDEMPOTENCY_STORAGE_UNAVAILABLE',pending:exactRetry
    })
    const result=await getPendingPublicChatRequestAtomic(pendingStorage(),chatId,kind,payload,()=>{
      // A matching draft with a known uncertain token must never allocate a
      // replacement: another tab may already have reconciled and cleared it.
      if(exactRetry)throw changedReceipt()
      return crypto.randomUUID()
    },{indexedDB:window.indexedDB,signal,isCurrent})
    if(exactRetry&&(result.key!==exactRetry.key||result.requestId!==exactRetry.requestId))throw changedReceipt()
    return result
  } catch (error: any) {
    if(isCurrent()&&error?.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE')status.value=error.message
    throw error
  }
}

async function clearPendingRequest(pending: { key: string; requestId: string }) {
  if(!session.value)return
  const chatId=session.value.id
  try{
    await clearPendingPublicChatRequestAtomic(pendingStorage(),chatId,pending,{
      indexedDB:window.indexedDB,
      signal:identityController.signal,isCurrent:captureChatOperation(true)
    })
  }catch{
    // A server-confirmed send is still successful; a failed local clear
    // retains its exact token for subsequent reconciliation, not a resend.
  }
}

// Only the exact physical send may settle the draft revision that initiated
// it. Content equality is insufficient: the buyer may have edited A→B→A,
// started composing, or changed accounts while the response was in flight.
function rememberTextDraft(pending:{key:string;requestId:string},revision:number,content:string){
  if(!session.value||confirmedDraftRevision===revision)return
  pendingTextDraftOwner={...pending,revision,content,identity:identityKey.value,token:auth.token,id:session.value.id,hash:session.value.hash}
}
function textDraftOwnerFor(pending:{key:string;requestId:string}){
  const owner=pendingTextDraftOwner
  return owner&&owner.key===pending.key&&owner.requestId===pending.requestId&&
    owner.identity===identityKey.value&&owner.token===auth.token&&owner.id===session.value?.id&&owner.hash===session.value?.hash?owner:null
}
function settleTextDraft(pending:{key:string;requestId:string},message:any){
  const owner=textDraftOwnerFor(pending)
  if(!owner)return true
  if(message?.type!=='text'||message.content!==owner.content)return false
  if(isComposing.value){
    // v-model/DOM may still be between candidates. Keep the owned token
    // until the final candidate or cancellation establishes a draft revision.
    deferredTextReceipt=owner
    return false
  }
  if(deferredTextReceipt===owner)deferredTextReceipt=null
  pendingTextDraftOwner=null
  if(owner.revision===draftRevision&&!isComposing.value&&draft.value.trim()===owner.content){
    // Retire the specific draft before releasing its durable request ID.
    // A simultaneous retry that captured the retired revision must not POST
    // even if another tab/state transaction produces a replacement token.
    confirmedDraftRevision=owner.revision
    draftRevision++
    draft.value=''
  }
  return true
}

async function reconcilePendingRequest(kind: 'text' | 'card' | 'media', pending: { key: string; requestId: string }, expected?: any, budgetMs?: number) {
  const isCurrent = captureChatOperation(true)
  const owner=kind==='text'?textDraftOwnerFor(pending):null
  try {
    const result = await request(`send-status?kind=${kind}&requestId=${encodeURIComponent(pending.requestId)}`,{},expected??(owner?{content:owner.content}:undefined),budgetMs)
    if (!isCurrent()) return false
    if (result.status === 'committed' && result.message) {
      const retire=kind!=='text'||settleTextDraft(pending,result.message)
      messages.value = mergePublicChatMessages(messages.value, [result.message])
      if(retire)await clearPendingRequest(pending)
      else if(isComposing.value)status.value=compositionReceiptNotice
      if(retire&&isCurrent()&&status.value===compositionReceiptNotice&&!isComposing.value&&!deferredTextReceipt)status.value='店铺客服在线，您可以直接留言'
      if(!isCurrent())return false
      await scroll()
      return isCurrent()
    }
    if (result.status === 'processing') status.value = '正在确认上一条消息是否已发送…'
    else if(result.status==='archived')status.value='旧发送回执已归档，请核实历史消息；未自动重发。'
  } catch {
    // A timeout or unavailable status endpoint is not evidence that the send failed.
  }
  return false
}

// One bounded recovery sweep per exact account/session/page generation.
// Keep a stable lexical cursor across deletes rather than indexing a moving
// list; otherwise clearing early receipts can jump past unexamined records.
let pendingStatusView:{isCurrent:()=>boolean;cursor:string;active:boolean;nextBackground:number}|null=null
async function reconcilePendingRequests(background=false) {
  if (accountIdentityPending()||hasRejectedChatScope()||!session.value||
      background&&(!open.value||document.hidden)) return
  const isCurrent=captureChatOperation(true)
  if(!pendingStatusView?.isCurrent())pendingStatusView={isCurrent,cursor:'',active:false,nextBackground:0}
  const view=pendingStatusView
  const started=performance.now()
  if(view.active||background&&started<view.nextBackground)return
  view.active=true
  view.nextBackground=started+15000
  const deadline=started+12000
  const mayContinue=()=>pendingStatusView===view&&isCurrent()&&(!background||open.value&&!document.hidden)
  try {
    if(auth.isAuthenticated&&!hasVerifiedBuyerScope()){
      try{await ensureVerifiedBuyerScope()}catch{return}
      if(!mayContinue())return
    }
    let pendingRequests:any[]
    try{
      pendingRequests=await listPendingPublicChatRequestsAtomic(pendingStorage(),session.value.id,{
        indexedDB:window.indexedDB,
        signal:identityController.signal,isCurrent
      })
    }catch{
      // Legacy localStorage can be a stale migration shadow. An unavailable
      // authoritative IndexedDB snapshot is not proof those IDs are pending.
      return
    }
    if(!mayContinue())return
    const known=pendingTextDraftOwner
    if(known&&textDraftOwnerFor(known)===known&&!pendingRequests.some(row=>row.kind==='text'&&row.key===known.key&&row.requestId===known.requestId)){
      // A different tab may already have retired the durable record. Still
      // reconcile the exact in-memory owner by status, never allocate anew.
      pendingRequests=[...pendingRequests,{kind:'text',key:known.key,requestId:known.requestId}]
    }
    const now=Date.now()
    const current=(record:any)=>Number.isSafeInteger(record.createdAt)&&now>=record.createdAt&&now-record.createdAt<30*24*60*60*1000
    const key=(record:any)=>JSON.stringify([current(record)?0:1,record.requestId,record.key])
    const ordered=pendingRequests.filter(record=>record.requestId).sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0)
    const first=ordered.findIndex(record=>key(record)>view.cursor)
    const index=first<0?0:first
    const selected=[...ordered.slice(index),...ordered.slice(0,index)].slice(0,20)
    for(const pending of selected){
      const remaining=deadline-performance.now()
      if(!mayContinue()||remaining<=0)return
      view.cursor=key(pending)
      await reconcilePendingRequest(pending.kind,pending,undefined,remaining)
    }
  }finally{
    if(pendingStatusView===view)view.active=false
  }
}

const tool = (x: string) => {
  more.value = false
  emoji.value = false

  if (x === '拍照') {
    camera.value?.click()
  } else if (x === '照片') {
    image.value?.click()
  } else if (x === '视频') {
    video.value?.click()
  } else if (x === '商品' || x === '订单') { void openPicker(x === '商品' ? 'products' : 'orders') } else { soon() }
}

const upload = async (e: Event, type: string) => {
  if(hasRejectedChatScope()){status.value=chatIdentityMismatchText;return}
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  if (!f || !session.value || sendingUpload.value) return

  const max = type === 'image' ? 10 : 50
  if (f.size > max * 1024 * 1024) {
    status.value = `${type === 'image' ? '图片' : '视频'}不能超过 ${max}MB`
    return
  }

  const isCurrent = captureChatOperation(true)
  const preparationSignal=identityController.signal
  let pending: { key: string; requestId: string } | null = null
  let expectedMedia:any
  const sendOwner=++mediaSendGeneration
  // The File object remains available; clear the shared input now, not in
  // a late finally that might belong to a different account's selection.
  el.value=''
  sendingUpload.value = true
  status.value = '正在上传...'
  try {
    const uploadFile = type === 'image' ? await compressImage(f, preparationSignal) : f
    const thumbnail = type === 'video' ? await getVideoThumbnail(f, preparationSignal) : null
    if (!isCurrent()) return
    const sourceFileHash = await sha256PublicChatFile(f, preparationSignal)
    if (!isCurrent()) return
    const sentName=f.name.trim()
    expectedMedia={type,size:uploadFile.size,fileName:new TextEncoder().encode(sentName).length<=255?sentName:undefined}
    const currentPending = await pendingRequest('media', { type, sourceFileHash, fileName: f.name, size: f.size, lastModified: f.lastModified })
    if(!isCurrent())return
    pending = currentPending
    const fd = new FormData()
    fd.append('file', uploadFile, f.name)
    if (thumbnail) fd.append('thumbnail', thumbnail, `${f.name}.thumbnail.jpg`)
    fd.append('type', type)
    fd.append('requestId', currentPending.requestId)

    const data = await request('upload', { method: 'POST', body: fd, headers: {} }, expectedMedia)
    if (!isCurrent()) return
    await clearPendingRequest(currentPending)
    if(!isCurrent())return
    messages.value = mergePublicChatMessages(messages.value, [data.message])
    more.value = false
    status.value = '上传成功'
    await scroll()
  } catch (err: any) {
    if (isCurrent() && err?.name !== 'AbortError') {
      const statusOnly=err?.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE'?err.pending:null
      const receipt=pending||statusOnly
      const reconciled = receipt ? await reconcilePendingRequest('media', receipt, expectedMedia) : false
      if (!isCurrent()) return
      status.value = reconciled ? '上传成功' : (err.message || '上传失败，请重试')
    }
  } finally {
    if(sendOwner===mediaSendGeneration)sendingUpload.value = false
    if (isCurrent()&&sendOwner===mediaSendGeneration) {
      emoji.value = false
      more.value = false
    }
  }
}

const scroll = async () => {
  const isCurrent=captureChatOperation(true)
  await nextTick()
  if(isCurrent())list.value?.scrollTo({ top: list.value.scrollHeight })
}

const load = async () => {
  if (hasRejectedChatScope()||!session.value || messageLoadOwner) return
  const owner=Symbol('history-load')
  const sameIdentity=captureChatOperation()
  const sameSession=captureChatOperation(true)
  const isCurrent=()=>messageLoadOwner===owner&&sameSession()
  const initial = !messagesLoaded
  const cursor=messageCursor
  const keepBottom = !initial && isNearBottom()
  messageLoadOwner=owner
  let rebuildSession = false
  let catchUp = false

  try {
    const action = initial ? 'messages?limit=50' : `messages?after_id=${cursor}&limit=100`
    const data = await request(action)
    if (!isCurrent()) return
    const page=validatePublicChatPage(data,{mode:initial?'latest':'newer',limit:initial?50:100,cursor})
    const incoming=page.items
    messages.value=mergePublicChatMessages(messages.value,incoming)
    messageCursor=page.nextCursor
    messagesLoaded = true
    if (initial) {
      hasOlderMessages.value=page.hasOlder
      olderMessageCursor=page.nextOlderCursor
    }
    catchUp=page.hasMore
    status.value = '店铺客服在线，您可以直接留言'
    if (initial || (incoming.length && keepBottom)) await scroll()
  } catch (e: any) {
    if (!isCurrent() || e?.name === 'AbortError') return
    if (e.status === 403 && e.message === '会话无效') {
      // A background poll can invalidate a session even when the user has
      // already closed/reloaded after an uncertain earlier text attempt.
      if(session.value){
        try{
          const pending=await listPendingPublicChatRequestsAtomic(pendingStorage(),session.value.id,{
            indexedDB:window.indexedDB,signal:identityController.signal,isCurrent
          })
          if(!isCurrent())return
          if(pending.some(item=>item.kind==='text'))markUncertainTextSession()
        }catch{
          if(!isCurrent())return
          // Unavailable authoritative pending state is not proof no text was sent.
          markUncertainTextSession()
        }
      }
      clearSession()
      session.value = null
      resetHistoryRequests()
      messages.value = []
      messageCursor = 0
      olderMessageCursor=null
      messagesLoaded = false
      hasOlderMessages.value = false
      rebuildSession = true
    } else {
      status.value = '消息同步失败，正在重试'
    }
  } finally {
    if (messageLoadOwner===owner)messageLoadOwner=null
  }

  if (rebuildSession && sameIdentity()) {
    await start()
    return
  }
  if (catchUp && sameSession()) void load()
}

const isNearBottom = () => {
  if (!list.value) return true
  return list.value.scrollHeight - list.value.scrollTop - list.value.clientHeight < 120
}

const loadOlderMessages = async () => {
  if (hasRejectedChatScope()||!session.value || !hasOlderMessages.value || loadingOlderMessages.value || !messages.value.length) return
  const beforeId=olderMessageCursor
  if (beforeId===null || !Number.isSafeInteger(beforeId) || beforeId<=0) return
  const owner=Symbol('older-history')
  const sameSession=captureChatOperation(true)
  const isCurrent=()=>olderLoadOwner===owner&&sameSession()
  olderLoadOwner=owner
  loadingOlderMessages.value = true
  const previousHeight = list.value?.scrollHeight || 0
  const previousTop = list.value?.scrollTop || 0
  try {
    const data = await request(`messages?before_id=${beforeId}&limit=50`)
    if (!isCurrent()) return
    const page=validatePublicChatPage(data,{mode:'older',limit:50,cursor:beforeId})
    messages.value=mergePublicChatMessages(page.items,messages.value)
    hasOlderMessages.value=page.hasOlder
    olderMessageCursor=page.nextOlderCursor
    await nextTick()
    if (isCurrent() && list.value) list.value.scrollTop = previousTop + (list.value.scrollHeight - previousHeight)
  } catch (error: any) {
    if (isCurrent() && error?.name !== 'AbortError') status.value = error.message || '历史消息加载失败'
  } finally {
    if (olderLoadOwner===owner){olderLoadOwner=null;loadingOlderMessages.value=false}
  }
}

const stopPolling = () => {
  if (timer.value) clearInterval(timer.value)
  timer.value = undefined
}

const startPolling = () => {
  stopPolling()
  if (open.value && !document.hidden && session.value && !hasRejectedChatScope()&&!accountIdentityPending()&&(!auth.isAuthenticated||hasVerifiedBuyerScope())) timer.value = window.setInterval(() => {void load();void reconcilePendingRequests(true)}, 2500)
}

const onVisibilityChange = () => {
  if (document.hidden) stopPolling()
  else if (open.value) {
    if(auth.isAuthenticated&&!hasVerifiedBuyerScope())void start()
    else {void load();startPolling()}
  }
}

// Opening the panel, clicking send while it opens and a session recovery
// may all need a session. Only one POST may create a chat for this context.
let sessionCreation: { controller: AbortController; identity: string; token:string; promise: Promise<void> } | null = null

async function ensureChatSession() {
  if(accountIdentityPending())throw new Error(awaitingAccountIdentity)
  if (session.value) return
  const controller = identityController
  const identity = identityKey.value
  const token=auth.token
  if (sessionCreation?.controller === controller && sessionCreation.identity === identity && sessionCreation.token===token) {
    return sessionCreation.promise
  }
  const isCurrent = captureChatOperation(true)
  const expectedBuyer=currentUserId()
  const promise = (async () => {
    const data = await request('start', {
      method: 'POST',
      body: JSON.stringify({
        name: buyerName.value,
        avatar: currentUserId()?auth.user?.avatar_url || '':'',
        browserId: browserId(), product: recentProduct(), source: new URLSearchParams(window.location.search).get('chat_source') === 'marketing' ? 'marketing' : 'storefront',
        ...(expectedBuyer?{expectedBuyerId:expectedBuyer}:{})
      })
    })
    if (!isCurrent()) return
    const verifiedSession=normalizePublicChatSession(data.session)
    if (!verifiedSession) throw new Error('客服接口未返回有效会话')
    // The server verified this token before creating the session. Do not
    // persist a credential under a different or unconfirmed local account.
    if(expectedBuyer&&data.verifiedBuyerId!==expectedBuyer)
      throw Object.assign(new Error('客服会话登录身份尚未确认，请刷新后重试。'),{status:503})
    if(!expectedBuyer&&data.verifiedBuyerId!==undefined&&data.verifiedBuyerId!=='')
      throw Object.assign(new Error(chatIdentityMismatchText),{status:403})
    session.value = verifiedSession
    if(expectedBuyer){
      verifiedBuyerScope={controller,identity,token,id:verifiedSession.id,hash:verifiedSession.hash}
    }
    saveSession()
  })()
  sessionCreation = { controller, identity, token, promise }
  try {
    await promise
  } finally {
    // An earlier account's completion must not release a newer flight.
    if (sessionCreation?.promise === promise) sessionCreation = null
  }
}

const start = async () => {
  if(accountIdentityPending()){status.value=awaitingAccountIdentity;return}
  const isCurrent = captureChatOperation()
  try {
    if (timer.value) clearInterval(timer.value)

    if (!session.value) session.value = readSession()
    if (!session.value) await ensureChatSession()

    if (!isCurrent() || !session.value) return
    const contextReady=await loadContext()
    if (!isCurrent() || hasRejectedChatScope() || !contextReady) return
    await load()
    if (!isCurrent()) return
    startPolling()
    void reconcilePendingRequests(true)
  } catch (error: any) {
    if (!isCurrent() || error?.name === 'AbortError') return
    console.warn('[KoshopChat]', 'start', { status: error?.status || 0 })
    status.value = '客服连接失败，请稍后重试'
  }
}

const show = () => {
  if (open.value) return
  open.value = true
  previousBodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  addViewportListeners()
  void start()
}

const close = () => {
  // Some browsers remove the native input without a compositionend event.
  // Preserve last committed text and never strand the send guard on reopen.
  if(isComposing.value&&compositionBaseline!==null)draft.value=compositionBaseline
  compositionBaseline=null
  isComposing.value=false
  pendingStatusView=null
  contextFlight=null
  verifiedBuyerScope=null
  buyerVerificationFlight=null
  invalidateSendOperations()
  resetHistoryRequests()
  resetPicker()
  open.value = false
  more.value = false
  emoji.value = false
  stopPolling()
  identityController.abort()
  identityController = new AbortController()
  removeViewportListeners()
  // Only the view that acquired the lock may release it. Do not undo a
  // subsequent explicit body policy change by another view.
  if (previousBodyOverflow !== null) {
    if (document.body.style.overflow === 'hidden') document.body.style.overflow = previousBodyOverflow
    previousBodyOverflow = null
  }
}

const send = async (canRebuildSession: boolean | Event = true) => {
  if(accountIdentityPending()){status.value=awaitingAccountIdentity;return}
  if(hasRejectedChatScope()){status.value=chatIdentityMismatchText;return}
  const content = draft.value.trim()
  const revision=draftRevision
  const notConfirmed=()=>confirmedDraftRevision!==revision
  if (!content || isComposing.value || sending.value) return
  if (!refreshUncertainTextNotice() || uncertainTextSessionNotice.value) {
    status.value = uncertainTextSessionNotice.value
    return
  }
  const isCurrent = captureChatOperation()
  const sendOwner=++textSendGeneration
  sending.value = true
  let pending: { key: string; requestId: string } | null = null
  let origin: { id: number; hash: string } | null = null
  const sameOrigin = () => Boolean(origin && session.value?.id === origin.id && session.value?.hash === origin.hash)

  try {
    if (!session.value) await start()
    if (!isCurrent()) return
    if (!session.value) throw new Error('客服连接失败，请稍后重试')
    origin = { ...session.value }
    const prior=pendingTextDraftOwner
    const exactRetry=prior&&prior.revision===revision&&prior.content===content&&textDraftOwnerFor(prior)
      ?{key:prior.key,requestId:prior.requestId}:undefined
    const currentPending = await pendingRequest('text', { content },notConfirmed,exactRetry)
    if(!isCurrent()||!sameOrigin()||!notConfirmed())return
    pending = currentPending
    rememberTextDraft(currentPending,revision,content)

    const postMessage = () => request('send', {
      method: 'POST',
      body: JSON.stringify({ content, requestId: currentPending.requestId })
    }, {content})
    let data: any
    try {
      data = await postMessage()
    } catch (error: any) {
      if (!isCurrent()) return
      if (!sameOrigin()) {
        markUncertainTextSession()
        return
      }
      if(error?.status===426){
        // This version gate never clears the durable token. Reload and check
        // the status before reusing it; do not create another attempt.
        status.value=error.message
        return
      }
      if (await reconcilePendingRequest('text', currentPending, {content})) {
        if (!isCurrent()) return
        status.value = deferredTextReceipt&&isComposing.value?compositionReceiptNotice:'店铺客服在线，您可以直接留言'
        return
      }
      if (!isCurrent()) return
      if (!sameOrigin()) {
        markUncertainTextSession()
        return
      }
      const invalidSession = error?.status === 403 && error?.message === '会话无效'
      if (canRebuildSession !== false && invalidSession) {
        // This request ID is scoped to the old chat on the server. Even if
        // the old session is invalid now, a previous attempt may have committed.
        // Persist the warning before recovery can yield, close or reload.
        // Recover the conversation only, never replay the uncertain send into it.
        markUncertainTextSession()
        clearSession()
        session.value = null
        resetHistoryRequests()
        messages.value = []
        messagesLoaded = false
        hasOlderMessages.value = false
        messageCursor = 0
        olderMessageCursor=null
        await start()
        if (isCurrent()) status.value = uncertainTextSessionNotice.value
        return
      }
      throw error
    }

    if (!isCurrent()) return
    if(!sameOrigin()){markUncertainTextSession();return}
    if (!data.ok || !data.message) throw new Error(data.message || '消息发送失败，请重试')
    const retire=settleTextDraft(currentPending,data.message)
    if(retire)await clearPendingRequest(currentPending)
    if(!isCurrent())return
    if(!sameOrigin()){markUncertainTextSession();return}
    messages.value = mergePublicChatMessages(messages.value, [data.message])
    status.value = !retire&&isComposing.value?compositionReceiptNotice:'店铺客服在线，您可以直接留言'
    await scroll()
  } catch (e: any) {
    if (!isCurrent()) return
    if (pending && !sameOrigin()) {
      markUncertainTextSession()
      return
    }
    if (e?.code === 'IDEMPOTENCY_STORAGE_UNAVAILABLE') {
      const statusOnly=e.pending
      if(statusOnly&&sameOrigin())rememberTextDraft(statusOnly,revision,content)
      const reconciled=statusOnly&&sameOrigin()?await reconcilePendingRequest('text',statusOnly,{content}):false
      if(!isCurrent()||!sameOrigin())return
      if(reconciled){
        status.value=deferredTextReceipt&&isComposing.value?compositionReceiptNotice:'店铺客服在线，您可以直接留言'
      }else status.value=e.message
    } else if (e?.name !== 'AbortError') {
      const reconciled = pending ? await reconcilePendingRequest('text', pending, {content}) : false
      if (!isCurrent()) return
      if (reconciled) {
        status.value = deferredTextReceipt&&isComposing.value?compositionReceiptNotice:'店铺客服在线，您可以直接留言'
      } else {
        console.warn('[KoshopChat]', 'send', { status: e?.status || 0 })
        status.value = '消息发送失败，请稍后重试'
      }
    }
  } finally {
    if(sendOwner===textSendGeneration)sending.value = false
  }
}


const browserId=()=>{let x=localStorage.getItem('koshop_browser_id');if(!x){x=crypto.randomUUID();localStorage.setItem('koshop_browser_id',x)}return x}
const recentProduct=()=>{try{return JSON.parse(localStorage.getItem('koshop_last_product')||'null')}catch{return null}}

// Concurrent opens/recovery for the same live chat share its read-only
// context query. An obsolete flight cannot populate a different scope or
// release the newer flight, even if its underlying fetch ignores abort.
let contextFlight:{isCurrent:()=>boolean;promise:Promise<boolean>}|null=null
async function loadContext():Promise<boolean>{
  if(contextFlight?.isCurrent())return contextFlight.promise
  const isCurrent = captureChatOperation(true)
  const promise=(async()=>{
    try {
      const data = await request('context')
      if (!isCurrent()) return false
      const expectedBuyer=currentUserId()
      const returnedBuyer=data?.buyer?.id
      // Successful context can also prove a stale local profile disagrees
      // with the authenticated account. Never continue into message history.
      if(expectedBuyer&&returnedBuyer!==undefined&&returnedBuyer!==null&&returnedBuyer!==''&&String(returnedBuyer)!==expectedBuyer){
        rejectCurrentChatIdentity()
        return false
      }
      if(hasRejectedChatScope()){
        if(!expectedBuyer||String(returnedBuyer??'')!==expectedBuyer){status.value=chatIdentityMismatchText;return false}
        rejectedChatScope=null
      }
      context.value = data
      return true
    } catch(error:any) {
      if (!isCurrent()) return false
      context.value = {}
      if(auth.isAuthenticated&&!hasVerifiedBuyerScope()){
        if(error?.name!=='AbortError')status.value=error?.message||'客服身份验证暂不可用，请稍后重试。'
        return false
      }
      return true
    }
  })()
  contextFlight={isCurrent,promise}
  try{return await promise}
  finally{if(contextFlight?.promise===promise)contextFlight=null}
}
function validPickerItems(data:any){
  return Array.isArray(data.items)&&!data.items.some((item:any)=>!item||typeof item!=='object'||Array.isArray(item)||!(typeof item.id==='string'&&item.id.trim()!==''||Number.isSafeInteger(item.id)&&item.id>0))
}
function validateOrderPickerPage(data:any,page:number){
  if(!validPickerItems(data)||data.items.length>30||data.items.some((item:any)=>typeof item.id==='string'?!(/^[1-9]/.test(item.id)&&!/[^0-9]/.test(item.id)&&item.id.length<=20&&(item.id.length<20||item.id<='18446744073709551615')):!Number.isSafeInteger(item.id)||item.id<=0)||data.page!==page||!(data.nextPage===null||Number.isSafeInteger(data.nextPage)&&data.nextPage===page+1))
    throw new Error('订单列表分页返回异常，请重试')
  return data
}
async function openPicker(kind:string){
  if(hasRejectedChatScope()){status.value=chatIdentityMismatchText;return}
  if (!['products','orders'].includes(kind) || kind==='orders'&&!canOpenOrderPicker.value) return
  resetPicker()
  const generation=pickerGeneration
  const isCurrent = captureChatOperation(true)
  try {
    const d = await request(kind==='orders'?'orders?page=1':kind)
    if (!isCurrent() || generation!==pickerGeneration) return
    if(kind==='orders')validateOrderPickerPage(d,1)
    else if(!validPickerItems(d))throw new Error('卡片列表返回异常，请重试')
    choices.value = d.items
    nextOrderPickerPage.value=kind==='orders'?d.nextPage:null
    picker.value = kind
  } catch(error:any) {
    if (isCurrent() && generation===pickerGeneration) {
      resetPicker()
      if (error?.name!=='AbortError') status.value=error?.message||'卡片列表加载失败，请重试'
    }
  }
}
async function loadMoreOrderChoices(){
  const page=nextOrderPickerPage.value
  if(picker.value!=='orders'||page===null||loadingOrderPickerPage.value||sendingCard.value)return
  const generation=pickerGeneration
  const current=captureChatOperation(true)
  const isCurrent=()=>current()&&generation===pickerGeneration&&picker.value==='orders'
  loadingOrderPickerPage.value=true
  try{
    const d=await request('orders?page='+page)
    if(!isCurrent())return
    validateOrderPickerPage(d,page)
    const known=new Set(choices.value.map(item=>String(item.id)))
    const additions:any[]=[]
    for(const item of d.items){const id=String(item.id);if(!known.has(id)){known.add(id);additions.push(item)}}
    choices.value=[...choices.value,...additions]
    nextOrderPickerPage.value=d.nextPage
  }catch(error:any){
    if(isCurrent()&&error?.name!=='AbortError')status.value=error?.message||'订单列表加载失败，请重试'
  }finally{
    if(isCurrent())loadingOrderPickerPage.value=false
  }
}
async function sendCard(x:any){
  if(hasRejectedChatScope()){status.value=chatIdentityMismatchText;return}
  if(sendingCard.value || !['products','orders'].includes(picker.value))return
  const pickerOwner=pickerGeneration
  const pickerKind=picker.value
  const isCurrent = captureChatOperation(true)
  const sendOwner=++cardSendGeneration
  sendingCard.value=true
  let pending:{key:string;requestId:string}|null=null
  let expectedCard:any
  try{
    const product=pickerKind==='products'
    if (!product && x.amount == null) return
    const payload:any=product
      ?{koshopType:'product_card',productId:x.id,title:x.title,price:x.price,cover:x.cover,url:x.url,text:`[商品] ${x.title}`}
      :{koshopType:'order_card',orderId:x.id,orderNo:x.orderNo,productTitle:x.productTitle,amount:x.amount,statusText:x.statusText,createdAt:x.createdAt,text:`[订单] ${x.orderNo}`}
    const identity=product?{type:'product_card',productId:x.id}:{type:'order_card',orderId:x.id}
    expectedCard=payload
    const currentPending=await pendingRequest('card',identity)
    if(!isCurrent()||pickerOwner!==pickerGeneration)return
    pending=currentPending
    payload.requestId=currentPending.requestId
    const d=await request('send-card',{method:'POST',body:JSON.stringify(payload)},expectedCard)
    if (!isCurrent()) return
    await clearPendingRequest(currentPending)
    if(!isCurrent())return
    messages.value=mergePublicChatMessages(messages.value,[d.message])
    if (pickerOwner===pickerGeneration) resetPicker()
    await scroll()
  }catch(error:any){
    if(isCurrent() && error?.name!=='AbortError'){
      const statusOnly=error?.code==='IDEMPOTENCY_STORAGE_UNAVAILABLE'?error.pending:null
      const receipt=pending||statusOnly
      const reconciled=receipt?await reconcilePendingRequest('card',receipt,expectedCard):false
      if (!isCurrent()) return
      if(reconciled){if(pickerOwner===pickerGeneration) resetPicker()}
      else status.value=error.message||'卡片发送失败，请重试'
    }
  }finally{
    if(sendOwner===cardSendGeneration)sendingCard.value=false
  }
}
function openCard(url:string){const route=publicChatProductRoute(url,location.origin);if(route){close();void router.push(route)}}
function openOrder(card:any){const route=publicChatOrderRoute(card,auth.isAuthenticated);if(route){close();void router.push(route)}}

const soon = () => alert('该功能即将上线')

const goShop = () => {
  close()
  void router.push('/')
}

watch([identityKey,()=>auth.token], () => {
  pendingStatusView=null
  contextFlight=null
  rejectedChatScope=null
  verifiedBuyerScope=null
  buyerVerificationFlight=null
  invalidateSendOperations()
  resetHistoryRequests()
  identityController.abort()
  identityController = new AbortController()
  stopPolling()
  session.value = readSession()
  observedRetryWarnings = []
  refreshUncertainTextNotice()
  draftRevision++
  pendingTextDraftOwner=null
  deferredTextReceipt=null
  compositionBaseline=null
  chatInputGeneration.value++
  draft.value = ''
  isComposing.value = false
  emoji.value = false
  more.value = false
  messages.value = []
  messageCursor = 0
  olderMessageCursor=null
  messagesLoaded = false
  hasOlderMessages.value = false
  context.value = {}
  resetPicker()
  status.value = '正在连接店铺客服…'
  if (open.value) void start()
})
onMounted(() => {
  addEventListener('koshop:open-chat', show)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('storage', onRetryWarningStorage)
})
onBeforeUnmount(() => {
  removeEventListener('koshop:open-chat', show)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('storage', onRetryWarningStorage)
  close()
})
</script>

<style scoped>
/* KOSHOP_CHAT_COLOR_CONTRAST_FIX_V1 */
.koshop-chat-overlay,
.koshop-chat-overlay * {
  color-scheme: light !important;
  forced-color-adjust: none;
  -webkit-tap-highlight-color: transparent;
}

.koshop-chat-panel {
  background: #f3f5f7 !important;
  color: #111827 !important;
  -webkit-text-fill-color: #111827;
}

.koshop-chat-panel header,
.koshop-chat-panel footer {
  background: #ffffff !important;
  color: #111827 !important;
  -webkit-text-fill-color: #111827;
}

.koshop-buyer-bubble {
  background: #ff6a00 !important;
  color: #ffffff !important;
  -webkit-text-fill-color: #ffffff !important;
  opacity: 1 !important;
}

.koshop-buyer-bubble *:not(img):not(video) {
  color: #ffffff !important;
  -webkit-text-fill-color: #ffffff !important;
}

.koshop-seller-bubble {
  background: #ffffff !important;
  color: #111827 !important;
  -webkit-text-fill-color: #111827 !important;
  opacity: 1 !important;
}

.koshop-seller-bubble *:not(img):not(video) {
  color: #111827 !important;
  -webkit-text-fill-color: #111827 !important;
}

.koshop-chat-input {
  background: #f1f2f6 !important;
  color: #111827 !important;
  -webkit-text-fill-color: #111827 !important;
  caret-color: #ff6a00 !important;
  opacity: 1 !important;
  border: 0 !important;
  outline: none !important;
  appearance: none;
  -webkit-appearance: none;
}

.koshop-chat-input::placeholder {
  color: #8b95a1 !important;
  -webkit-text-fill-color: #8b95a1 !important;
  opacity: 1 !important;
}

.koshop-chat-send {
  background: #ff6a00 !important;
  color: #ffffff !important;
  -webkit-text-fill-color: #ffffff !important;
  opacity: 1 !important;
  visibility: visible !important;
  border: 0 !important;
  appearance: none;
  -webkit-appearance: none;
}

.koshop-chat-icon-btn,
.koshop-chat-plus {
  background: #f1f5f9 !important;
  color: #111827 !important;
  -webkit-text-fill-color: #111827 !important;
  opacity: 1 !important;
  border: 0 !important;
  appearance: none;
  -webkit-appearance: none;
}

@media (prefers-color-scheme: dark) {
  .koshop-chat-panel {
    background: #f3f5f7 !important;
    color: #111827 !important;
    -webkit-text-fill-color: #111827;
  }

  .koshop-chat-panel header,
  .koshop-chat-panel footer {
    background: #ffffff !important;
    color: #111827 !important;
    -webkit-text-fill-color: #111827;
  }

  .koshop-chat-input {
    background: #f1f2f6 !important;
    color: #111827 !important;
    -webkit-text-fill-color: #111827 !important;
  }

  .koshop-chat-send {
    background: #ff6a00 !important;
    color: #ffffff !important;
    -webkit-text-fill-color: #ffffff !important;
  }

  .koshop-buyer-bubble {
    background: #ff6a00 !important;
    color: #ffffff !important;
    -webkit-text-fill-color: #ffffff !important;
  }

  .koshop-seller-bubble {
    background: #ffffff !important;
    color: #111827 !important;
    -webkit-text-fill-color: #111827 !important;
  }
}
</style>

