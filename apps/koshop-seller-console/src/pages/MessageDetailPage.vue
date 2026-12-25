<template>
  <div class="chat-page">
    <QuickRepliesPage v-if="quickPage && composerAvailable" @close="quickPage=false" @select="selectQuick" />
    <template v-else>
      <TopBar :title="readOnly ? (conversation.buyerName || '买家') + ' · 聊天记录' : (conversation.buyerName || '买家咨询')" :tag="conversation.orderStatus" back fallback="/messages">
        <button type="button" class="history-link" @click="navigate(readOnly ? '/messages/' + route.chatId : '/messages/' + route.chatId + '/history')">{{ readOnly ? '返回接待' : '查看历史' }}</button>
      </TopBar>
      <main ref="messageStream" class="message-stream">
        <button
          v-if="hasOlder"
          type="button"
          class="load-older"
          :disabled="loadingOlder"
          @click="loadOlder"
        >
          {{ loadingOlder ? '正在加载…' : '加载更早消息' }}
        </button>
        <p v-if="error" class="error">{{ error }}</p>
        <p v-if="pendingSendNotice && !readOnly" class="error" role="status">{{ pendingSendNotice }}</p>
        <p v-if="!readOnly && (pendingCleanup.ids.size || pendingCleanup.overflow)" class="error" role="status">上一条发送结果已确认，但无法确认本地发送记录已清理；请核实历史消息，不要重复发送。</p>
        <section v-if="!readOnly && archivedPending.size" aria-label="已归档的旧发送记录">
          <p class="empty">请先核对旧消息编号及历史记录。解除待确认记录不会发送任何新消息。</p>
          <button v-for="candidate in archivedPendingList" :key="candidate.requestId" type="button" class="load-older"
            :disabled="Boolean(archiveResolving)" @click="previewArchivedPending(candidate)">
            {{ archiveResolving===candidate.requestId ? '正在核实…' : '查看旧消息 #' + candidate.messageId + '（' + archivedActionLabel(candidate.action) + '）' }}
          </button>
          <div v-if="archivePreview" aria-label="已归档旧消息只读预览">
            <MessageBubble :item="archivePreview.message" />
            <button type="button" class="load-older" :disabled="Boolean(archiveResolving)" @click="confirmArchivedPending(archivePreview.candidate)">已核对这条旧消息，解除本地待确认记录</button>
          </div>
        </section>
        <p v-if="archiveActionNotice && !readOnly" class="empty" role="status">{{ archiveActionNotice }}</p>
        <div v-for="(m,i) in messages" :key="m.id" :data-message-id="m.id">
          <time v-if="i===0 || messages[i-1].createdAt!==m.createdAt">{{ formatBeijingDateTime(m.createdAt) }}</time>
          <MessageBubble :item="m" />
        </div>
      </main>

      <div v-if="picker && composerAvailable" class="card-picker">
        <input v-if="picker==='products'" v-model="keyword" placeholder="搜索商品" @input="scheduleChoicesSearch" />
        <button v-for="x in choices" :key="x.id" :disabled="sendingCard" :aria-busy="sendingCard" @click="sendCard(x)">
          <b>{{ picker==='products' ? x.title : x.orderNo }}</b>
          <span>{{ picker==='products' ? (x.price==null?'价格未确认':'¥'+x.price) : x.productTitle+' · ¥'+x.amount+' · '+x.statusText }}</span>
        </button>
        <button v-if="nextChoicePage!==null" type="button" :disabled="choicesLoading || sendingCard" @click="loadMoreChoices">{{ picker==='products'?'加载更多商品':'加载更多订单' }}</button>
        <p v-if="choicesLoading" class="empty">正在加载…</p>
        <p v-else-if="!choices.length && !error" class="empty">暂无可发送内容</p>
      </div>

      <QuickActionPanel v-if="more && composerAvailable" @action="action" />
      <p v-if="!readOnly && !draftConversationAuthorized && !error" class="empty" role="status">正在核实当前会话权限…</p>
      <p v-if="draftConversationAuthorized && draftScopeNotice" class="empty" role="status">{{draftScopeNotice}}</p>
      <button v-if="draftConversationAuthorized && !draftAvailable" type="button" class="load-older" @click="ensureDraftOwner">重新确认卖家身份以加载草稿</button>
      <section v-if="composerAvailable && currentDraftConflict!==undefined" class="card-picker" role="status">
        <p>另一标签页已修改此会话草稿。当前输入尚未覆盖已保存草稿，请核对后选择。</p>
        <pre style="white-space:pre-wrap;overflow-wrap:anywhere">{{currentDraftConflict || '（已清空）'}}</pre>
        <button type="button" @click="resolveDraftConflict('adopt')">采用已保存草稿</button>
        <button type="button" @click="resolveDraftConflict('overwrite')">保留当前输入并覆盖</button>
      </section>
      <ChatComposer
        v-if="composerAvailable"
        :key="String(route.chatId || '')"
        :draft="currentDraft"
        @draft-change="saveComposerDraft"
        @composition-change="composerCompositionChanged"
        ref="composer"
        @openQuick="quickPage=true"
        @send="sendAuthorized"
        @upload="uploadAuthorized"
        @more="more=!more"
        @action="action"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, nextTick, watch } from 'vue'
import { route, navigate } from '../router'
import { formatBeijingDateTime } from '../utils/time'
import { createConversationLoader, validateSellerMessagePage, isSellerConversationReadDenied } from '../utils/conversation-loader.mjs'
import { mergeMessages, latestMessageId } from '../utils/message-history.mjs'
import { resolveChatAction } from '../utils/chatActionPolicy.mjs'
import { loadVerifiedDraftsAtomic, editVerifiedDraftAtomic } from '../utils/verified-conversation-draft-store.mjs'
import { getConversationDraft, validVerifiedDraftScope, hasUnverifiedConversationDrafts, setConversationDraft } from '../utils/conversation-drafts.mjs'
import { currentUser, captureSellerLoginAttempt } from '../auth'
import { captureSellerArchivedCandidate, sameSellerArchivedCandidate, rememberSellerArchivedCandidate, releaseSellerArchivedPending, sellerArchivedPreviewQuery, sellerArchivedPreviewMessage, type SellerArchivedCandidate } from '../utils/seller-archived-pending-resolution.mjs'
import { createSellerTextDraftReceipts } from '../utils/seller-text-draft-receipts.mjs'
import { createSellerPendingStatusSweep } from '../utils/seller-pending-status-sweep.mjs'
import { createSellerVerifiedPendingIdentity, type VerifiedSellerPendingOwner } from '../utils/seller-verified-pending-identity.mjs'
import { isUncertainMessageRequest, uncertainMessageRequestText, recordSellerCleanupResult } from '../utils/message-request-outcome.mjs'
import { assertSellerSourceFile, assertSellerPreparedFile, sha256SellerChatFile } from '../utils/sellerChatFileHash.mjs'
import { compressImage, getVideoThumbnail, isImage, isVideo } from '../utils/chatMedia'
import { isCommittedSellerMessage } from '../utils/seller-send-ack.mjs'
import TopBar from '../components/TopBar.vue'
import MessageBubble from '../components/MessageBubble.vue'
import ChatComposer from '../components/ChatComposer.vue'
import QuickActionPanel from '../components/QuickActionPanel.vue'
import QuickRepliesPage from '../components/QuickRepliesPage.vue'

const readOnly = computed(() => route.value.readOnly === true)
const conversation = ref<any>({})
const messages = ref<any[]>([])
const error = ref('')
const more = ref(false)
const quickPage = ref(false)
const composer = ref<any>()
const conversationLoader = createConversationLoader()
const picker = ref('')
const choices = ref<any[]>([])
const choicesLoading = ref(false)
const nextChoicePage = ref<number|null>(null)
// A pending card owns only its conversation. Another chat can send
// independently, but reopening the original chat must not start a second
// attempt until its original request has settled.
const cardSendOwners = ref(new Map<string, symbol>())
const sendingCard = computed(() => cardSendOwners.value.has(String(route.value.chatId || '')))
const pageSeller = currentUser.value?.username
const currentSellerSession = captureSellerLoginAttempt()
const isSellerPageCurrent = () => typeof pageSeller === 'string' && Boolean(pageSeller.trim()) && currentSellerSession() && currentUser.value?.username === pageSeller
const pendingAuthority = createSellerVerifiedPendingIdentity(isSellerPageCurrent)
const draftsByConversation = ref(new Map<string,string>())
// Each chat's last successfully observed durable text is independent of the
// editable input. A stale document must not overwrite another tab's draft.
let draftBaseline=new Map<string,string>()
const draftConflicts=ref(new Map<string,string>())
const draftScopeReady=ref(false)
const draftScopeNotice=ref('正在确认卖家身份以加载草稿…')
let verifiedDraftOwner:VerifiedSellerPendingOwner|undefined
let draftBindingGeneration=0
let draftBinding:{owner:VerifiedSellerPendingOwner;promise:Promise<boolean>}|null=null
type DraftWrite={owner:VerifiedSellerPendingOwner;chatId:string;content:string;revision:number;resolution?:{mode:'adopt'|'overwrite';expected:string;viewGeneration:number};resolve:(saved:boolean)=>void}
const draftWrites=new Map<string,DraftWrite>()
let draftWriteActive=false
const draftAvailable=computed(()=>draftScopeReady.value&&isSellerPageCurrent()&&pendingAuthority.current()===verifiedDraftOwner)
// Verified seller identity alone does not prove authorization for this
// conversation. A formerly accessible chat may have been reassigned.
const authorizedDraftChat=ref('')
const draftConversationAuthorized=computed(()=>Boolean(authorizedDraftChat.value)&&authorizedDraftChat.value===String(route.value.chatId||'')&&!readOnly.value&&isSellerPageCurrent())
const composerAvailable=computed(()=>draftConversationAuthorized.value&&draftAvailable.value)
const currentDraft = computed(() => composerAvailable.value?getConversationDraft(draftsByConversation.value, route.value.chatId):'')
const currentDraftConflict=computed(()=>composerAvailable.value?draftConflicts.value.get(String(route.value.chatId||'')):undefined)
function setDraftConflict(chatId:string,saved:string|undefined){
  const conflicts=new Map(draftConflicts.value)
  conflicts.delete(chatId)
  if(saved!==undefined)conflicts.set(chatId,saved)
  while(conflicts.size>100)conflicts.delete(conflicts.keys().next().value!)
  draftConflicts.value=conflicts
}

function resetDraftOwner(){
  draftBindingGeneration++;draftBinding=null
  verifiedDraftOwner=undefined;draftScopeReady.value=false
  // Do not erase either prior verified or unverified legacy drafts from disk.
  draftsByConversation.value=new Map();draftBaseline=new Map();draftConflicts.value=new Map()
  draftScopeNotice.value='卖家身份尚未确认，请重新加载；旧草稿已保留。'
}
async function bindDraftOwner(owner:VerifiedSellerPendingOwner){
  const generation=draftBindingGeneration
  const current=()=>generation===draftBindingGeneration&&isSellerPageCurrent()&&pendingAuthority.current()===owner
  if(!current()||!validVerifiedDraftScope(owner.scope))return false
  if(verifiedDraftOwner===owner&&draftScopeReady.value)return true
  if(draftBinding?.owner===owner)return draftBinding.promise
  const promise=(async()=>{
    const drafts=await loadVerifiedDraftsAtomic(owner.scope,{isCurrent:current})
    if(!current())return false
    verifiedDraftOwner=owner
    draftsByConversation.value=drafts
    draftBaseline=new Map(drafts);draftConflicts.value=new Map()
    sellerTextDrafts.loaded()
    draftScopeReady.value=true
    draftScopeNotice.value=hasUnverifiedConversationDrafts(String(pageSeller||''))
      ?'旧版草稿未记录可核实的卖家身份，已保留且不会自动载入。':''
    return true
  })()
  draftBinding={owner,promise}
  try{return await promise}finally{if(draftBinding?.promise===promise)draftBinding=null}
}
const pendingIdentity={
  current:()=>draftScopeReady.value&&verifiedDraftOwner===pendingAuthority.current()?verifiedDraftOwner:undefined,
  async get(){
    const owner=await pendingAuthority.get()
    if(!await bindDraftOwner(owner))throw Object.assign(new Error('无法确认当前卖家草稿身份；本次未发送。'),{code:'IDEMPOTENCY_SCOPE_UNAVAILABLE'})
    return owner
  },
  rejectResponse(response:Response,owner:VerifiedSellerPendingOwner){
    const rejected=pendingAuthority.rejectResponse(response,owner)
    if(rejected&&verifiedDraftOwner===owner)resetDraftOwner()
    return rejected
  },
}
async function ensureDraftOwner(){
  if(readOnly.value||!isSellerPageCurrent())return
  try{await pendingIdentity.get()}
  catch{
    if(isSellerPageCurrent()&&(!verifiedDraftOwner||pendingAuthority.current()!==verifiedDraftOwner))resetDraftOwner()
  }
}
const keyword = ref('')
const hasOlder = ref(false)
const loadingOlder = ref(false)
const messageStream = ref<HTMLElement>()
const initialLoaded = ref(false)
const sellerTextDrafts=createSellerTextDraftReceipts()
const pendingStatusSweep = createSellerPendingStatusSweep()
const pendingSendNotice = ref('')
const pendingCleanup = ref({ids:new Set<string>(),overflow:false})
const archivedPending=ref(new Map<string,SellerArchivedCandidate>())
const archivedPendingList=computed(()=>Array.from(archivedPending.value.values()))
const archivePreview=ref<{candidate:SellerArchivedCandidate;message:any}|null>(null)
const archiveResolving=ref('')
const archiveActionNotice=ref('')
const archiveUnreviewable=ref(false)
let archiveResolutionOwner: symbol | null = null
const archivedActionLabel=(action:SellerArchivedCandidate['action'])=>action==='text'?'文本':action==='media'?'媒体':'卡片'
function resetArchiveReview() {
 archivedPending.value=new Map();archivePreview.value=null;archiveResolutionOwner=null
 archiveResolving.value='';archiveActionNotice.value='';archiveUnreviewable.value=false
}

const lastMessageId = ref(0)
// Both directions use fetched page boundaries, not locally acknowledged rows.
let oldestFetchedMessageId: number | null = null
let timer: number | undefined
let lastRead: any
let readViewGeneration = 0
const readInFlight = new Map<number, AbortController>()
let pollController: AbortController | undefined
let olderController: AbortController | undefined
let choicesController: AbortController | undefined
let choicesSequence = 0
let choicesDebounceTimer: number | undefined
const operationControllers = new Set<AbortController>()

function beginOperation(timeoutMs: number) {
  const controller = new AbortController()
  operationControllers.add(controller)
  let timedOut = false
  const timeout = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  return {
    controller,
    timedOut: () => timedOut,
    finish() {
      clearTimeout(timeout)
      operationControllers.delete(controller)
    },
  }
}

async function flushDraftWrites(){
  if(draftWriteActive)return
  draftWriteActive=true
  try{
    while(draftWrites.size){
      const key=draftWrites.keys().next().value!
      const write=draftWrites.get(key)!
      draftWrites.delete(key)
      const current=()=>isSellerPageCurrent()&&verifiedDraftOwner===write.owner&&pendingAuthority.current()===write.owner
        &&(!write.resolution||composerAvailable.value&&String(route.value.chatId||'')===write.chatId&&readViewGeneration===write.resolution.viewGeneration&&!sellerTextDrafts.isComposing(write.chatId,write.owner.scope,readViewGeneration))
      try{
        if(!current()){write.resolve(false);continue}
        // An ordinary edit queued before a conflict was discovered is not
        // consent to overwrite. Only an explicit decision can use the
        // exact saved text shown in the conflict panel as its expectation.
        const conflict=draftConflicts.value.get(write.chatId)
        if(write.resolution?conflict!==write.resolution.expected:conflict!==undefined){
          write.resolve(false);continue
        }
        const expectedContent=write.resolution?.expected??draftBaseline.get(write.chatId)??''
        await editVerifiedDraftAtomic(write.owner.scope,write.chatId,write.content,{isCurrent:current,expectedContent})
        if(!current()){write.resolve(false);continue}
        draftBaseline.delete(write.chatId)
        if(write.content)draftBaseline.set(write.chatId,write.content)
        while(draftBaseline.size>256)draftBaseline.delete(draftBaseline.keys().next().value!)
        if(write.resolution){
          // An input edit during the decision's transaction must survive.
          // It is not part of the decision the user explicitly approved.
          if(sellerTextDrafts.revision(write.chatId)!==write.revision){
            setDraftConflict(write.chatId,write.content)
            write.resolve(false);continue
          }
          if(write.resolution.mode==='adopt'){
            sellerTextDrafts.edit(write.chatId)
            draftsByConversation.value=setConversationDraft(draftsByConversation.value,write.chatId,write.content)
            sellerTextDrafts.markPersisted(write.chatId,sellerTextDrafts.revision(write.chatId))
          }
          setDraftConflict(write.chatId,undefined)
        }
        sellerTextDrafts.markPersisted(write.chatId,write.revision)
        write.resolve(true)
      }catch(e){
        if(current()){
          const failure=e as {code?:string;savedContent?:unknown}
          if(failure?.code==='DRAFT_CONFLICT'&&typeof failure.savedContent==='string')setDraftConflict(write.chatId,failure.savedContent)
          else draftScopeNotice.value='无法持久保存当前草稿，请检查浏览器存储；当前输入仅保留在页面中。'
        }
        write.resolve(false)
      }
    }
  }finally{draftWriteActive=false}
}
function saveDraft(chatId: string | number | null | undefined, value: string):Promise<boolean> {
  if (chatId === undefined || chatId === null || String(chatId) === '') return Promise.resolve(false)
  const owner=verifiedDraftOwner
  if(!owner||!isSellerPageCurrent()||pendingAuthority.current()!==owner||!draftScopeReady.value){
    if(isSellerPageCurrent()&&owner&&pendingAuthority.current()!==owner)resetDraftOwner()
    return Promise.resolve(false)
  }
  sellerTextDrafts.edit(chatId)
  draftsByConversation.value=setConversationDraft(draftsByConversation.value,chatId,value)
  if(draftConflicts.value.has(String(chatId)))return Promise.resolve(false)
  return queueDraftWrite(owner,String(chatId),value)
}
function queueDraftWrite(owner:VerifiedSellerPendingOwner,chatId:string,value:string,resolution?:DraftWrite['resolution']):Promise<boolean>{
  const key=owner.scope+':'+chatId
  return new Promise(resolve=>{
    // Coalesce input without writing stale whole maps. The count of
    // waiting edits is bounded and different chats modify only their row.
    draftWrites.get(key)?.resolve(false)
    draftWrites.delete(key)
    if(draftWrites.size>=100){
      draftScopeNotice.value='草稿保存积压，请稍后重试；当前输入仅保留在页面中。'
      resolve(false);return
    }
    draftWrites.set(key,{owner,chatId:String(chatId),content:value,revision:sellerTextDrafts.revision(chatId),resolution,resolve})
    void flushDraftWrites()
  })
}
function saveComposerDraft(value:string){
  return composerAvailable.value?saveDraft(route.value.chatId,value):Promise.resolve(false)
}
function composerCompositionChanged(active:boolean,token:symbol){
  if(!active){sellerTextDrafts.endComposition(token);return}
  const owner=verifiedDraftOwner,chatId=String(route.value.chatId||'')
  if(!owner||!composerAvailable.value||!chatId)return
  sellerTextDrafts.beginComposition(chatId,owner.scope,readViewGeneration,token)
}
function sendAuthorized(content:string,complete:(success:boolean)=>void){
  if(!composerAvailable.value||verifiedDraftOwner&&sellerTextDrafts.isComposing(String(route.value.chatId||''),verifiedDraftOwner.scope,readViewGeneration)){complete(false);return}
  return send(content,complete)
}
function uploadAuthorized(file:File,done:()=>void){
  if(!composerAvailable.value){done();return}
  return upload(file,done)
}
function resolveDraftConflict(mode:'adopt'|'overwrite'):Promise<boolean>{
  const owner=verifiedDraftOwner,chatId=String(route.value.chatId||'')
  const expected=currentDraftConflict.value
  if(!owner||!composerAvailable.value||!chatId||expected===undefined||sellerTextDrafts.isComposing(chatId,owner.scope,readViewGeneration))return Promise.resolve(false)
  const content=mode==='adopt'?expected:getConversationDraft(draftsByConversation.value,chatId)
  return queueDraftWrite(owner,chatId,content,{mode,expected,viewGeneration:readViewGeneration})
}
async function settleSellerTextDraft(chatId:string|number,scope:string,requestId:string,content:string){
  // The DOM can contain uncommitted IME input while v-model still exposes
  // the original draft. Do not consume an owned receipt or release its ID
  // until composition ends; a later status sweep will settle that same ID.
  if(sellerTextDrafts.isComposing(chatId,scope,readViewGeneration))return 'retain-token'
  if(sellerTextDrafts.hasPersistenceFence(chatId,scope,requestId)){
    const recovered=await saveDraft(chatId,getConversationDraft(draftsByConversation.value,chatId))
    if(recovered===false||sellerTextDrafts.isComposing(chatId,scope,readViewGeneration))return 'retain-token'
    sellerTextDrafts.clearPersistenceFence(chatId,scope,requestId)
  }
  const decision=sellerTextDrafts.settle(chatId,scope,requestId,content,getConversationDraft(draftsByConversation.value,chatId))
  if(decision==='clear-draft'||decision==='clear-token'&&sellerTextDrafts.needsPersistence(chatId)){
    const saved=await saveDraft(chatId,decision==='clear-draft'?'':getConversationDraft(draftsByConversation.value,chatId))
    // The confirmed receipt must not release its durable send ID while the
    // old unsent draft may still be present on disk after storage failure.
    if(saved===false){sellerTextDrafts.markPersistenceFence(chatId,scope,requestId);return 'retain-token'}
  }
  return decision
}

function abortOperations() {
  for (const controller of operationControllers) controller.abort()
  operationControllers.clear()
}

const selectQuick = (content: string) => {
  if(!composerAvailable.value)return
  const id=String(route.value.chatId||''),generation=readViewGeneration
  quickPage.value = false
  nextTick(() => {
    if(composerAvailable.value&&readViewGeneration===generation&&String(route.value.chatId||'')===id)composer.value?.replace(content)
  })
}

function action(value: any) {
  if(!composerAvailable.value)return
  const raw = Array.isArray(value) ? value[0] : value
  const target = resolveChatAction(raw)
  if (target === 'products') void openPicker('products')
  else if (target === 'orders') void openPicker('orders')
  else if (target === 'photo') composer.value?.openPhoto()
  else if (target === 'video') composer.value?.openVideo()
}

async function openPicker(kind: 'products' | 'orders') {
  if (readOnly.value || document.hidden) return
  cancelChoiceLoad()
  picker.value = kind
  keyword.value = ''
  choices.value = []
  more.value = false
  await loadChoices()
}

async function loadChoices(page=1,append=false) {
  clearChoicesDebounce()
  const id = route.value.chatId
  const kind = picker.value
  if (!id || !kind || readOnly.value || document.hidden) { choicesLoading.value=false; return }
  choicesController?.abort()
  const controller = new AbortController()
  choicesController = controller
  const sequence = ++choicesSequence
  if(!append){choices.value=[];nextChoicePage.value=null}
  choicesLoading.value = true
  let timedOut=false
  const timeout = window.setTimeout(() => {timedOut=true;controller.abort()}, 10000)
  const query='?page='+page+(kind==='products'&&keyword.value.trim()?'&keyword='+encodeURIComponent(keyword.value.trim()):'')
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/${kind}${query}`, {
      signal: controller.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (sequence !== choicesSequence || route.value.chatId !== id || picker.value !== kind || readOnly.value || document.hidden) return
    if (controller.signal.aborted) { if(timedOut)error.value='列表加载超时，请重试';return }
    if (!response.ok || data.ok!==true) throw new Error(data.message || '列表加载失败')
    if (!Array.isArray(data.items) || data.items.some((item:any)=>!item || typeof item!=='object' || Array.isArray(item) || !(typeof item.id==='string' && item.id.trim()!=='' || Number.isSafeInteger(item.id) && item.id>0))) throw new Error('卡片列表返回异常，请重试')
    {
      if(data.page!==page||!(data.nextPage===null||Number.isSafeInteger(data.nextPage)&&data.nextPage===page+1)||data.items.length>30||kind==='orders'&&data.items.some((item:any)=>typeof item.id==='string'?!(/^[1-9]/.test(item.id)&&!/[^0-9]/.test(item.id)&&item.id.length<=20&&(item.id.length<20||item.id<='18446744073709551615')):!Number.isSafeInteger(item.id)||item.id<=0))throw new Error(kind==='orders'?'订单列表分页响应异常，请重试':'商品列表分页响应异常，请重试')
      const known=new Set(append?choices.value.map(item=>String(item.id)):[])
      const additions:any[]=[]
      for(const item of data.items){const id=String(item.id);if(!known.has(id)){known.add(id);additions.push(item)}}
      choices.value=append?[...choices.value,...additions]:additions
      nextChoicePage.value=data.nextPage
    }
    error.value = ''
  } catch (e: any) {
    if (sequence === choicesSequence && route.value.chatId === id && picker.value===kind && !readOnly.value && !document.hidden && (timedOut || e?.name !== 'AbortError')) {
      error.value = timedOut?'列表加载超时，请重试':e.message || '列表加载失败'
    }
  } finally {
    clearTimeout(timeout)
    if (choicesController === controller) {choicesController=undefined;choicesLoading.value=false}
  }
}

async function loadMoreChoices(){
  const page=nextChoicePage.value
  if(!['products','orders'].includes(picker.value)||page===null||choicesLoading.value||sendingCard.value)return
  await loadChoices(page,true)
}

function clearChoicesDebounce() {
  if(choicesDebounceTimer!==undefined){clearTimeout(choicesDebounceTimer);choicesDebounceTimer=undefined}
}
function cancelChoiceLoad(){
  clearChoicesDebounce()
  choicesController?.abort()
  choicesController=undefined
  choicesSequence++
  choicesLoading.value=false
}
function scheduleChoicesSearch(){
  if(picker.value!=='products'||readOnly.value||document.hidden||!route.value.chatId)return
  cancelChoiceLoad()
  choices.value=[]
  nextChoicePage.value=null
  choicesLoading.value=true
  const owner=choicesSequence,id=route.value.chatId,view=readViewGeneration
  choicesDebounceTimer=window.setTimeout(()=>{
    choicesDebounceTimer=undefined
    if(owner!==choicesSequence)return
    if(picker.value==='products'&&route.value.chatId===id&&readViewGeneration===view&&!readOnly.value&&!document.hidden)void loadChoices()
    else choicesLoading.value=false
  },250)
}

function appendMessages(incoming: any[], forceScroll = false, advanceCursor = false) {
  if (!incoming?.length) return
  const shouldScroll = forceScroll || nearBottom()
  const known = new Set(messages.value.map(message => String(message.id)))
  const added = incoming.filter(message => message?.id !== undefined && !known.has(String(message.id)))
  messages.value = mergeMessages(messages.value, incoming)
  error.value = ''
  if (advanceCursor) lastMessageId.value = Math.max(lastMessageId.value, latestMessageId(incoming))
  if (added.length) {
    void presentTail(String(route.value.chatId || ''), shouldScroll)
  }
}

async function sendCard(item: any) {
  const id = route.value.chatId
  const chatKey = String(id || '')
  if (!isSellerPageCurrent() || !id || cardSendOwners.value.has(chatKey) || readOnly.value || !['products','orders'].includes(picker.value)) return
  const cardOwner = Symbol('card-send')
  const viewOwner=readViewGeneration
  const pickerOwner=choicesSequence
  const isCurrent=()=>isSellerPageCurrent() && route.value.chatId===id && readViewGeneration===viewOwner && !readOnly.value
  const operation = beginOperation(15000)
  cardSendOwners.value.set(chatKey,cardOwner)
  let responseStatus: number | undefined
  let responseParsed = true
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
  const requestPayload = payload
  let requestId = ''
  let pendingOwner: VerifiedSellerPendingOwner | undefined

  try {
    pendingOwner = pendingIdentity.current() ?? await pendingIdentity.get()
    if (!isCurrent() || operation.controller.signal.aborted) return
    requestId = await pendingOwner.requests.getOrCreateIdempotencyKey(id, 'card', requestPayload, undefined, undefined, () => isCurrent() && !operation.controller.signal.aborted, operation.controller.signal)
    if (!isCurrent() || pendingIdentity.current()!==pendingOwner || operation.controller.signal.aborted) return
    const requestBody = { ...requestPayload, requestId }
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/cards`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-koshop-seller-pending-scope': pendingOwner.scope },
      body: JSON.stringify(requestBody),
      signal: operation.controller.signal,
    })
    responseStatus = response.status
    if(pendingIdentity.rejectResponse(response,pendingOwner)){
      if(isCurrent()){resetArchiveReview();pendingSendNotice.value='卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。'}
      throw new Error('卖家发送身份已变更；未自动重发。')
    }
    const data = await response.json().then(value => { if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.ok === 'boolean') return value; responseParsed = false; return {} }).catch(() => { responseParsed = false; return {} })
    // HTTP rejection and business success conflict; neither proves the send failed.
    if (!response.ok && data.ok === true) {
      responseStatus = undefined
      responseParsed = false
      throw new Error('发送结果尚未确认')
    }
    if (!response.ok || !data.ok) throw new Error(data.message || '卡片发送失败')
    if (!isCommittedSellerMessage(data.message, 'card', requestPayload)) {
      responseParsed = false
      throw new Error('发送结果尚未确认')
    }
    const cleared = await pendingOwner?.requests.clearIdempotencyKey(id, 'card', requestPayload, requestId)
    if(isCurrent()&&pendingIdentity.current()===pendingOwner)recordSellerCleanupResult(pendingCleanup.value,requestId,cleared)
    if (isCurrent()&&pendingIdentity.current()===pendingOwner) {
      const newerPicker=choicesSequence!==pickerOwner
      if (!newerPicker) {
        cancelChoiceLoad()
        picker.value = ''
        choices.value = []
        nextChoicePage.value=null
      }
      if (data.message) {
        const newerPickerError=newerPicker?error.value:undefined
        appendMessages([data.message], true, false)
        if (newerPickerError!==undefined) error.value=newerPickerError
      }
    }
  } catch (e: any) {
    const statusRequired = !requestId && e?.code === 'IDEMPOTENCY_STATUS_REQUIRED'
    const blockedBeforeSend = statusRequired || (!requestId && ['IDEMPOTENCY_STORAGE_UNAVAILABLE','IDEMPOTENCY_SCOPE_UNAVAILABLE'].includes(e?.code))
    const uncertain = !blockedBeforeSend && isUncertainMessageRequest({ timedOut: operation.timedOut(), status: responseStatus, responseParsed, errorName: e?.name })
    if (!uncertain && e?.name !== 'AbortError') {
      if (requestId) {
        const cleared=await pendingOwner?.requests.clearIdempotencyKey(id, 'card', requestPayload, requestId)
        if(isCurrent())recordSellerCleanupResult(pendingCleanup.value,requestId,cleared)
      }
    }
    if (isCurrent()) {
      if (uncertain) {
        if (choicesSequence===pickerOwner || !error.value) error.value = uncertainMessageRequestText('卡片发送')
        void reconcilePendingSends(id, 3)
      } else if (e?.name !== 'AbortError' && choicesSequence===pickerOwner) {
        error.value = e.message || '卡片发送失败'
        if(statusRequired)void reconcilePendingSends(id, 3)
      }
    }
  } finally {
    operation.finish()
    if (cardSendOwners.value.get(chatKey)===cardOwner) cardSendOwners.value.delete(chatKey)
  }
}

const nearBottom = () => document.documentElement.scrollHeight - innerHeight - scrollY < 160
// Read only after the rendered tail reaches the unobscured viewport. Fetching
// a newer message while looking at older history (or another panel) is not reading it.
function readPresentedTail() {
  if (document.hidden || readOnly.value || quickPage.value || picker.value || more.value) return
  const stream = messageStream.value
  const latest = messages.value.at(-1)
  const tail = stream?.lastElementChild
  if (!stream || !latest || !tail || tail.getAttribute('data-message-id') !== String(latest.id)) return
  const page = stream.closest('.chat-page')
  if (!page) return
  const top = Math.max(0, page.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0)
  const bottom = Math.min(innerHeight, page.querySelector('.composer')?.getBoundingClientRect().top ?? innerHeight)
  const bounds = tail.getBoundingClientRect()
  if (bounds.height <= 0 || bounds.bottom <= top || bounds.bottom > bottom + 1) return
  void read(String(route.value.chatId || ''), latest.id)
}

async function presentTail(id: string, shouldScroll: boolean) {
  const generation = readViewGeneration
  await nextTick()
  if (!id || generation !== readViewGeneration || String(route.value.chatId || '') !== id || document.hidden || quickPage.value || picker.value || more.value) return
  if (shouldScroll) scrollTo(0, document.body.scrollHeight)
  readPresentedTail()
}

async function read(id: string, messageId: any) {
  const targetId = Number(messageId)
  if (readOnly.value || !id || !Number.isSafeInteger(targetId) || targetId <= 0 || targetId <= (Number(lastRead) || 0)) return
  if (readInFlight.has(targetId)) return
  const operation = beginOperation(5000)
  const generation = readViewGeneration
  readInFlight.set(targetId, operation.controller)
  const isOwner = () => generation === readViewGeneration
    && String(route.value.chatId || '') === id && !readOnly.value
    && readInFlight.get(targetId) === operation.controller && !operation.controller.signal.aborted
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: targetId }),
      signal: operation.controller.signal,
    })
    if (!isOwner()) return
    if (!response.ok) {
      if (isSellerConversationReadDenied(response.status)) closeDeniedRead()
      return
    }
    // A successful HTTP status alone is not a confirmed read commit. Keep
    // the previous cursor on malformed/business-failure acknowledgements.
    const data = await response.json()
    if (isOwner() && data && typeof data === 'object' && !Array.isArray(data) && data.ok === true) {
      lastRead = Math.max(Number(lastRead) || 0, targetId)
    }
  } catch {} finally {
    if (readInFlight.get(targetId) === operation.controller) readInFlight.delete(targetId)
    operation.finish()
  }
}

async function load(force = false) {
  const id = route.value.chatId
  if (!id) return
  const generation=readViewGeneration
  const isCurrent=()=>isSellerPageCurrent()&&readViewGeneration===generation && route.value.chatId===id
  const shouldScroll = force || nearBottom()
  try {
    const result = await conversationLoader.load(id)
    if (!result || !isCurrent()||String(result.chatId)!==String(id)) return
    conversation.value = result.conversation
    messages.value = mergeMessages(messages.value, result.messages)
    hasOlder.value = result.messagePagination.hasOlder===true
    oldestFetchedMessageId = result.messagePagination.nextBeforeId===null?null:Number(result.messagePagination.nextBeforeId)
    lastMessageId.value = Number(result.messagePagination.nextAfterId)
    initialLoaded.value = true
    authorizedDraftChat.value=String(id)
    error.value = ''
    void presentTail(String(id), shouldScroll)
  } catch (e: any) {
    if (isCurrent()) {
      if (isSellerConversationReadDenied(e?.status)) closeDeniedRead()
      else error.value = e.message || '消息加载失败'
    }
  }
}

async function pollNewer() {
  const id = route.value.chatId
  if (!id || readOnly.value) return
  if (!initialLoaded.value) {
    void load(true)
    return
  }
  if (pollController) return

  const controller = new AbortController()
  pollController = controller
  const generation=readViewGeneration
  const afterId=lastMessageId.value
  const isOwner=()=>generation===readViewGeneration && route.value.chatId===id && pollController===controller && !readOnly.value
  const query = new URLSearchParams({ after_id: String(afterId), limit: '100' })
  let timedOut=false
  const timeout = window.setTimeout(() => {timedOut=true;controller.abort()}, 10000)
  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/messages?${query}`, {
      signal: controller.signal,
    })
    if (!isOwner() || controller.signal.aborted) return
    if (!response.ok && isSellerConversationReadDenied(response.status)) {
      closeDeniedRead()
      return
    }
    const data = await response.json().catch(() => ({}))
    if (!isOwner() || controller.signal.aborted) return
    if (!response.ok) throw new Error(data.message || '消息同步失败')
    const page=validateSellerMessagePage(data,{mode:'newer',limit:100,cursor:afterId})
    error.value = ''
    appendMessages(page.items, false, true)
  } catch (e: any) {
    if (isOwner() && (timedOut || (!controller.signal.aborted && e?.name!=='AbortError'))) error.value = timedOut?'消息同步超时，请重试':(e.message || '消息同步失败')
  } finally {
    clearTimeout(timeout)
    if (pollController === controller) pollController = undefined
  }
}

async function loadOlder() {
  const id = route.value.chatId
  const beforeId=oldestFetchedMessageId
  if (!id || beforeId===null || !Number.isSafeInteger(beforeId) || beforeId<=0 || !hasOlder.value || loadingOlder.value) return

  const controller = new AbortController()
  olderController = controller
  const generation=readViewGeneration
  const isOwner=()=>generation===readViewGeneration && route.value.chatId===id && olderController===controller
  loadingOlder.value = true
  const query = new URLSearchParams({ before_id: String(beforeId), limit: '50' })
  const previousHeight = document.documentElement.scrollHeight
  const previousTop = scrollY
  let timedOut=false
  const timeout = window.setTimeout(() => {timedOut=true;controller.abort()}, 10000)

  try {
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/messages?${query}`, {
      signal: controller.signal,
    })
    if (!isOwner() || controller.signal.aborted) return
    if (!response.ok && isSellerConversationReadDenied(response.status)) {
      closeDeniedRead()
      return
    }
    const data = await response.json().catch(() => ({}))
    if (!isOwner() || controller.signal.aborted) return
    if (!response.ok) throw new Error(data.message || '历史消息加载失败')
    const page=validateSellerMessagePage(data,{mode:'older',limit:50,cursor:beforeId})
    messages.value = mergeMessages(page.items, messages.value)
    hasOlder.value = page.pagination.hasOlder===true
    oldestFetchedMessageId=page.pagination.nextBeforeId===null?null:Number(page.pagination.nextBeforeId)
    await nextTick()
    if (!isOwner() || controller.signal.aborted) return
    const heightDelta = document.documentElement.scrollHeight - previousHeight
    scrollTo(0, previousTop + heightDelta)
    error.value = ''
  } catch (e: any) {
    if (isOwner() && (timedOut || (!controller.signal.aborted && e?.name!=='AbortError'))) error.value = timedOut?'历史消息加载超时，请重试':(e.message || '历史消息加载失败')
  } finally {
    clearTimeout(timeout)
    if (olderController === controller) {
      olderController = undefined
      loadingOlder.value = false
    }
  }
}

// A definitive denial of a direct conversation/history read means this
// view no longer belongs to the seller. Detach it before older requests
// or previously dispatched send callbacks can restore visible content.
// Keep durable drafts and pending idempotency keys for later reconciliation.
function closeDeniedRead() {
  authorizedDraftChat.value=''
  readViewGeneration++
  readInFlight.clear()
  stop()
  conversationLoader.cancel()
  conversation.value = {}
  messages.value = []
  picker.value = ''
  choices.value = []
  nextChoicePage.value = null
  keyword.value = ''
  quickPage.value = false
  more.value = false
  hasOlder.value = false
  loadingOlder.value = false
  initialLoaded.value = false
  lastMessageId.value = 0
  oldestFetchedMessageId = null
  lastRead = undefined
  error.value = '当前客服无权查看此会话'
  navigate(readOnly.value ? '/messages/history' : '/messages')
}

async function send(content: string, complete: (success: boolean) => void = () => {}) {
  const id = route.value.chatId
  if (!isSellerPageCurrent() || !id || readOnly.value) {
    complete(false)
    return
  }
  const draftRevision=sellerTextDrafts.revision(id)
  const notConfirmed=()=>sellerTextDrafts.notConfirmed(id,draftRevision)
  const viewOwner=readViewGeneration
  const isCurrent=()=>isSellerPageCurrent() && route.value.chatId===id && readViewGeneration===viewOwner && !readOnly.value
  error.value = ''
  const operation = beginOperation(15000)
  let responseStatus: number | undefined
  let responseParsed = true
  const requestPayload = { content }
  let requestId = ''
  let pendingOwner: VerifiedSellerPendingOwner | undefined
  try {
    pendingOwner = pendingIdentity.current() ?? await pendingIdentity.get()
    if (!isCurrent() || operation.controller.signal.aborted) {complete(false);return}
    const exactRetry=sellerTextDrafts.retry(id,pendingOwner.scope,draftRevision,content)
    const changedReceipt=()=>Object.assign(new Error('原发送凭证已变更，请核实旧发送回执；本次未重发。'),{code:'IDEMPOTENCY_STATUS_REQUIRED'})
    const candidate=await pendingOwner.requests.getOrCreateIdempotencyKey(id, 'text', requestPayload, undefined,
      exactRetry?()=>{throw changedReceipt()}:undefined,
      () => isCurrent() && !operation.controller.signal.aborted && notConfirmed(),operation.controller.signal)
    if(!isCurrent()||pendingIdentity.current()!==pendingOwner||operation.controller.signal.aborted||!notConfirmed()){complete(false);return}
    if(exactRetry&&candidate!==exactRetry)throw changedReceipt()
    requestId=candidate
    sellerTextDrafts.remember(id,pendingOwner.scope,requestId,draftRevision,content)
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-koshop-seller-pending-scope': pendingOwner.scope },
      body: JSON.stringify({ ...requestPayload, requestId }),
      signal: operation.controller.signal,
    })
    responseStatus = response.status
    if(pendingIdentity.rejectResponse(response,pendingOwner)){
      if(isCurrent()){resetArchiveReview();pendingSendNotice.value='卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。'}
      throw new Error('卖家发送身份已变更；未自动重发。')
    }
    const data = await response.json().then(value => { if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.ok === 'boolean') return value; responseParsed = false; return {} }).catch(() => { responseParsed = false; return {} })
    // HTTP rejection and business success conflict; neither proves the send failed.
    if (!response.ok && data.ok === true) {
      responseStatus = undefined
      responseParsed = false
      throw new Error('发送结果尚未确认')
    }
    if (!response.ok || !data.ok) throw new Error(data.message || '发送失败')
    if (!isCommittedSellerMessage(data.message, 'text', requestPayload)) {
      responseParsed = false
      throw new Error('发送结果尚未确认')
    }
    // Settle the captured draft before releasing its durable send number.
    let retain=true
    if(isSellerPageCurrent()&&pendingIdentity.current()===pendingOwner){
      const decision=await settleSellerTextDraft(id,pendingOwner.scope,requestId,data.message.content)
      retain=decision==='retain-token'||decision==='mismatch'
    }
    if(!retain){
      const cleared = await pendingOwner?.requests.clearIdempotencyKey(id, 'text', requestPayload, requestId)
      if(isCurrent()&&pendingIdentity.current()===pendingOwner)recordSellerCleanupResult(pendingCleanup.value,requestId,cleared)
    }else if(isCurrent())pendingSendNotice.value=pendingOwner&&sellerTextDrafts.isComposing(id,pendingOwner.scope,readViewGeneration)?'发送已确认，输入法尚在编辑；结束输入后将继续核对草稿，未自动重发。':'发送已经确认，但草稿尚未确认保存；保留原凭证，未自动重发。'
    if (isCurrent()&&pendingIdentity.current()===pendingOwner) {
      complete(true)
      if (data.message) appendMessages([data.message], true, false)
    } else complete(false)
  } catch (e: any) {
    complete(false)
    const statusRequired = !requestId && e?.code === 'IDEMPOTENCY_STATUS_REQUIRED'
    const blockedBeforeSend = statusRequired || (!requestId && ['IDEMPOTENCY_STORAGE_UNAVAILABLE','IDEMPOTENCY_SCOPE_UNAVAILABLE'].includes(e?.code))
    const uncertain = !blockedBeforeSend && isUncertainMessageRequest({ timedOut: operation.timedOut(), status: responseStatus, responseParsed, errorName: e?.name })
    if (!uncertain && e?.name !== 'AbortError' && requestId) {
      const cleared=await pendingOwner?.requests.clearIdempotencyKey(id, 'text', requestPayload, requestId)
      if(cleared&&pendingOwner)sellerTextDrafts.forget(id,pendingOwner.scope,requestId)
      if(isCurrent())recordSellerCleanupResult(pendingCleanup.value,requestId,cleared)
    }
    if (isCurrent()) {
      if (uncertain) {
        error.value = uncertainMessageRequestText('发送')
        void reconcilePendingSends(id, 3)
      } else if (e?.name !== 'AbortError') {
        error.value = e.message || '发送失败，请稍后重试'
        if(statusRequired)void reconcilePendingSends(id, 3)
      }
    }
  } finally {
    operation.finish()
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
  if (!isSellerPageCurrent() || !id || readOnly.value) {
    finish()
    return
  }
  const viewOwner=readViewGeneration
  const isCurrent=()=>isSellerPageCurrent() && route.value.chatId===id && readViewGeneration===viewOwner && !readOnly.value
  const operation = beginOperation(60000)
  let responseStatus: number | undefined
  let responseParsed = true
  let uploadAction = '上传'
  let requestId = ''
  let pendingOwner: VerifiedSellerPendingOwner | undefined
  let requestPayload: { type: 'image' | 'video'; name: string; size: number; lastModified: number; sourceFileHash: string } | undefined
  let dispatched = false

  try {
    const type = isVideo(file) ? 'video' : isImage(file) ? 'image' : ''
    if (!type) throw new Error('文件格式不支持')
    uploadAction = type === 'image' ? '图片上传' : '视频上传'
    assertSellerSourceFile(file)
    error.value = '正在上传...'
    const uploadFile = type === 'image' ? await compressImage(file, operation.controller.signal) : file
    const thumbnail = type === 'video' ? await getVideoThumbnail(file, operation.controller.signal) : null
    if (operation.controller.signal.aborted || !isCurrent()) {
      if (isCurrent() && operation.timedOut()) error.value = '上传准备超时，文件尚未提交，请重新选择文件。'
      return
    }
    assertSellerPreparedFile(uploadFile,type)
    const sourceFileHash = await sha256SellerChatFile(file, operation.controller.signal)
    if (!isCurrent() || operation.controller.signal.aborted) return
    requestPayload = { type, name: file.name, size: file.size, lastModified: file.lastModified, sourceFileHash }
    pendingOwner = pendingIdentity.current() ?? await pendingIdentity.get()
    if (!isCurrent() || operation.controller.signal.aborted) return
    requestId = await pendingOwner.requests.getOrCreateIdempotencyKey(id, 'media', requestPayload, undefined, undefined, () => isCurrent() && !operation.controller.signal.aborted, operation.controller.signal)
    if (!isCurrent() || pendingIdentity.current()!==pendingOwner || operation.controller.signal.aborted) return
    const form = new FormData()
    form.append('file', uploadFile, file.name)
    form.append('type', type)
    form.append('requestId', requestId)
    if (thumbnail) form.append('thumbnail', thumbnail, file.name + '.thumbnail.jpg')

    dispatched = true
    const response = await fetch(`/api/koshop-seller/messages/conversations/${id}/upload`, {
      method: 'POST',
      headers: { 'x-koshop-seller-pending-scope': pendingOwner.scope },
      body: form,
      signal: operation.controller.signal,
    })
    responseStatus = response.status
    if(pendingIdentity.rejectResponse(response,pendingOwner)){
      if(isCurrent()){resetArchiveReview();pendingSendNotice.value='卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。'}
      throw new Error('卖家发送身份已变更；未自动重发。')
    }
    const data = await response.json().then(value => { if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.ok === 'boolean') return value; responseParsed = false; return {} }).catch(() => { responseParsed = false; return {} })
    // HTTP rejection and business success conflict; neither proves the send failed.
    if (!response.ok && data.ok === true) {
      responseStatus = undefined
      responseParsed = false
      throw new Error('发送结果尚未确认')
    }
    if (!response.ok || !data.ok) throw new Error(data.message || '上传失败')
    if (!isCommittedSellerMessage(data.message, 'media', { type, fileName: file.name, size: uploadFile.size })) {
      responseParsed = false
      throw new Error('发送结果尚未确认')
    }
    const cleared = await pendingOwner?.requests.clearIdempotencyKey(id, 'media', requestPayload, requestId)
    if(isCurrent()&&pendingIdentity.current()===pendingOwner)recordSellerCleanupResult(pendingCleanup.value,requestId,cleared)
    if (isCurrent()&&pendingIdentity.current()===pendingOwner) {
      if (error.value === '正在上传...') error.value = ''
      appendMessages([data.message], true, false)
    }
  } catch (e: any) {
    if (!dispatched) {
      // No request was issued by this attempt. Keep any pre-existing
      // unresolved identity; never classify preparation failure as a send.
      if (isCurrent() && (operation.timedOut() || e?.name === 'TimeoutError')) error.value = '上传准备超时，本次文件尚未提交，请重新选择文件。'
      else if (isCurrent() && e?.name !== 'AbortError') {
        error.value = e.message || '上传准备失败，请重试'
        if(e?.code==='IDEMPOTENCY_STATUS_REQUIRED')void reconcilePendingSends(id, 3)
      }
      return
    }
    const statusRequired = !requestId && e?.code === 'IDEMPOTENCY_STATUS_REQUIRED'
    const blockedBeforeSend = statusRequired || (!requestId && ['IDEMPOTENCY_STORAGE_UNAVAILABLE','IDEMPOTENCY_SCOPE_UNAVAILABLE'].includes(e?.code))
    const uncertain = !blockedBeforeSend && isUncertainMessageRequest({ timedOut: operation.timedOut(), status: responseStatus, responseParsed, errorName: e?.name })
    if (!uncertain && e?.name !== 'AbortError' && requestId && requestPayload) {
      const cleared=await pendingOwner?.requests.clearIdempotencyKey(id, 'media', requestPayload, requestId)
      if(isCurrent())recordSellerCleanupResult(pendingCleanup.value,requestId,cleared)
    }
    if (isCurrent()) {
      if (uncertain) {
        error.value = uncertainMessageRequestText(uploadAction)
        void reconcilePendingSends(id, 3)
      } else if (e?.name !== 'AbortError') {
        error.value = e.message || '上传失败'
      }
    }
  } finally {
    operation.finish()
    finish()
  }
}

function stopReads() {
  if (timer !== undefined) {
    clearInterval(timer)
    timer = undefined
  }
  pollController?.abort()
  pollController = undefined
  cancelChoiceLoad()
  olderController?.abort()
  olderController = undefined
  loadingOlder.value = false
}

function stop() {
  stopReads()
  abortOperations()
}

function start() {
  stopReads()
  if (!document.hidden && !readOnly.value) {
    timer = window.setInterval(() => {
      if (initialLoaded.value) {
        readPresentedTail()
        void pollNewer()
        if(route.value.chatId)void reconcilePendingSends(route.value.chatId, 1, true)
      } else void load(true)
    }, 2000)
  }
}

function visibility() {
  if (document.hidden) {
    stopReads()
    conversationLoader.cancel()
  } else if (!readOnly.value) {
    void ensureDraftOwner()
    start()
    if(picker.value)void loadChoices()
    if (initialLoaded.value) {
      readPresentedTail()
      void pollNewer()
    } else void load(true)
  }
}

async function reconcilePendingSends(chatId: string | number, attempts = 1, background = false) {
  const id = String(chatId)
  const viewOwner=readViewGeneration
  const isCurrent=()=>isSellerPageCurrent() && readViewGeneration===viewOwner && !readOnly.value && String(route.value.chatId || '')===id
  if (!isCurrent()) return
  const sweep = pendingStatusSweep.begin(`${viewOwner}:${id}`, background)
  if (!sweep) return
  try {
    const owner = pendingIdentity.current() ?? await pendingIdentity.get()
    const ownsPendingView=()=>isCurrent()&&pendingIdentity.current()===owner
    if(!ownsPendingView() || sweep.remaining()<1)return
    const records=owner.requests.listPendingIdempotencyKeys(id)
    const known=sellerTextDrafts.known(id,owner.scope)
    if(known&&!records.some(record=>record.requestId===known.requestId))
      records.push({action:'text',requestId:known.requestId})
    const pending = sweep.select(records)
    for (const record of pending) {
      if (!ownsPendingView() || sweep.remaining()<1) return
      sweep.advance(record)
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (!ownsPendingView() || sweep.remaining()<1) return
        try {
          const query = new URLSearchParams({ kind: record.action, requestId: record.requestId })
          const response = await fetch(`/api/koshop-seller/messages/conversations/${encodeURIComponent(id)}/send-status?${query}`, {
            headers: {'x-koshop-seller-pending-scope':owner.scope},
            signal: AbortSignal.timeout(Math.max(1,Math.floor(Math.min(5000,sweep.remaining())))),
          })
          if(pendingIdentity.rejectResponse(response,owner)){
            if(isCurrent()){resetArchiveReview();pendingSendNotice.value='卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。'}
            return
          }
          const data = await response.json().catch(() => ({}))
          if (response.ok && data?.ok === true && data.status === 'committed' && isCommittedSellerMessage(data.message, record.action)) {
            // Exact old proof can still retire its own ID within this document;
            // the bound request helper independently checks the captured lease.
            let retain=false
            if(record.action==='text'&&isSellerPageCurrent()&&pendingIdentity.current()===owner){
              const decision=await settleSellerTextDraft(id,owner.scope,record.requestId,data.message.content)
              if(decision==='mismatch'){
                if(ownsPendingView())pendingSendNotice.value='旧发送回执正文与原请求不匹配；保留发送凭证，未重发。'
                break
              }
              retain=decision==='retain-token'
              if(retain&&ownsPendingView())pendingSendNotice.value=sellerTextDrafts.isComposing(id,owner.scope,readViewGeneration)?'发送已确认，输入法尚在编辑；结束输入后将继续核对草稿，未自动重发。':'已确认历史发送，但该草稿归属未知；保留原凭证供核对，未自动重发。'
            }
            if(!retain){
              const cleared=owner.requests.clearIdempotencyKeyByRequestId(id,record.action,record.requestId)
              if(ownsPendingView()){
                recordSellerCleanupResult(pendingCleanup.value,record.requestId,cleared)
                if(cleared===true&&record.action==='text'&&pendingSendNotice.value==='发送已确认，输入法尚在编辑；结束输入后将继续核对草稿，未自动重发。'&&!sellerTextDrafts.isComposing(id,owner.scope,readViewGeneration))pendingSendNotice.value=''
              }
            }
            // Background reconciliation must not close a newly opened card picker.
            if (ownsPendingView()) appendMessages([data.message], false, false)
            break
          }
          if (!ownsPendingView()) return
          if(response.ok&&data?.ok===true&&data.status==='archived'){
            const candidate=captureSellerArchivedCandidate(record,data,owner.scope)
            // A full review list should not starve later proven receipts:
            // keep rotating any candidate not yet presented to the seller.
            if(!candidate){archiveUnreviewable.value=true;sweep.rememberArchived(record)}
            else if(rememberSellerArchivedCandidate(archivedPending.value,candidate))sweep.rememberArchived(record)
            else archiveUnreviewable.value=true
            pendingSendNotice.value='旧发送回执已归档，请核实历史消息；未自动重发。'
            break
          }
          if (attempt + 1 < attempts && sweep.remaining()>250*(attempt+1)) {
            await new Promise(resolve => window.setTimeout(resolve, 250 * (attempt + 1)))
          }
        } catch {
          // Keep the request ID. The seller can safely retry the same payload with the same ID.
          break
        }
      }
    }
  } catch (e:any) {
    if(isCurrent()&&!pendingSendNotice.value)pendingSendNotice.value=e?.code==='IDEMPOTENCY_SCOPE_UNAVAILABLE'?e.message:'无法读取待确认发送记录，请检查浏览器存储；未自动重发。'
  } finally { sweep.finish() }
}

async function previewArchivedPending(candidate: SellerArchivedCandidate) {
  const id=String(route.value.chatId||'')
  const viewOwner=readViewGeneration,owner=pendingIdentity.current()
  const isCurrent=()=>Boolean(owner&&pendingIdentity.current()===owner&&isSellerPageCurrent()&&readViewGeneration===viewOwner&&!readOnly.value&&String(route.value.chatId||'')===id)
  if(!id||!owner||!isCurrent()||archiveResolutionOwner||!sameSellerArchivedCandidate(archivedPending.value.get(candidate.requestId),candidate))return
  const query=sellerArchivedPreviewQuery(candidate)
  if(!query)return
  const lock=Symbol('archive-preview')
  archiveResolutionOwner=lock;archiveResolving.value=candidate.requestId
  archivePreview.value=null;archiveActionNotice.value=''
  try{
    const response=await fetch(`/api/koshop-seller/messages/conversations/${encodeURIComponent(id)}/messages?${query}`,{
      headers:{'x-koshop-seller-pending-scope':owner.scope},signal:AbortSignal.timeout(5000)
    })
    if(pendingIdentity.rejectResponse(response,owner)){
      if(isSellerPageCurrent()&&readViewGeneration===viewOwner){resetArchiveReview();pendingSendNotice.value='卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。'}
      return
    }
    const data=response.ok?await response.json():null
    if(!isCurrent()||archiveResolutionOwner!==lock||!sameSellerArchivedCandidate(archivedPending.value.get(candidate.requestId),candidate))return
    const message=sellerArchivedPreviewMessage(candidate,data)
    if(message)archivePreview.value={candidate,message}
    else archiveActionNotice.value='无法核实旧消息内容，保留原发送身份。未发送新消息。'
  }catch{
    if(isCurrent())archiveActionNotice.value='旧消息读取暂不可用，保留原发送身份。未发送新消息。'
  }finally{
    if(archiveResolutionOwner===lock){archiveResolutionOwner=null;archiveResolving.value=''}
  }
}

async function confirmArchivedPending(candidate: SellerArchivedCandidate) {
  const id=String(route.value.chatId||'')
  const viewOwner=readViewGeneration,owner=pendingIdentity.current()
  const isCurrent=()=>Boolean(owner&&pendingIdentity.current()===owner&&isSellerPageCurrent()&&readViewGeneration===viewOwner&&!readOnly.value&&String(route.value.chatId||'')===id)
  if(!id||!owner||!isCurrent()||archiveResolutionOwner||!sameSellerArchivedCandidate(archivedPending.value.get(candidate.requestId),candidate)||!sameSellerArchivedCandidate(archivePreview.value?.candidate,candidate))return
  const lock=Symbol('archive-review')
  archiveResolutionOwner=lock;archiveResolving.value=candidate.requestId
  archiveActionNotice.value=''
  try{
    const outcome=await releaseSellerArchivedPending({
      candidate,ownerScope:owner.scope,isCurrent,
      hasPending:record=>sameSellerArchivedCandidate(archivedPending.value.get(record.requestId),record)&&owner.requests.listPendingIdempotencyKeys(id).some(p=>p.action===record.action&&p.requestId===record.requestId),
      confirmReviewed:record=>confirm('请确认已核对所展示的本会话旧消息 #'+record.messageId+'。本操作仅解除本地待确认状态，保留服务端发送身份，不会发送任何消息。确定继续？'),
      readStatus:async record=>{
        const query=new URLSearchParams({kind:record.action,requestId:record.requestId})
        const response=await fetch(`/api/koshop-seller/messages/conversations/${encodeURIComponent(id)}/send-status?${query}`,{
          headers:{'x-koshop-seller-pending-scope':owner.scope},signal:AbortSignal.timeout(5000)
        })
        if(pendingIdentity.rejectResponse(response,owner)){
          if(isSellerPageCurrent()&&readViewGeneration===viewOwner){resetArchiveReview();pendingSendNotice.value='卖家发送身份已变更，请刷新卖家页面或重新登录；未自动重发。'}
          return null
        }
        if(!response.ok)return null
        return response.json()
      },
      clearExact:record=>owner.requests.clearIdempotencyKeyByRequestId(id,record.action,record.requestId)
    })
    if(!isCurrent()||archiveResolutionOwner!==lock)return
    if(outcome==='released'){
      archivedPending.value.delete(candidate.requestId)
      archivePreview.value=null
      recordSellerCleanupResult(pendingCleanup.value,candidate.requestId,true)
      if(!archivedPending.value.size&&!archiveUnreviewable.value&&pendingSendNotice.value==='旧发送回执已归档，请核实历史消息；未自动重发。')pendingSendNotice.value=''
      archiveActionNotice.value='已解除该旧发送记录的本地待确认状态。没有发送新消息；如需新消息，请核对后自行发送。'
    }else if(outcome==='cleanup_unconfirmed'){
      recordSellerCleanupResult(pendingCleanup.value,candidate.requestId,false)
      archiveActionNotice.value='旧发送记录仍未确认清理，请稍后核对。未发送新消息。'
    }else if(outcome!=='cancelled'){
      archiveActionNotice.value='无法重新核实这条已归档回执，保留旧发送身份。未发送新消息。'
    }
  }finally{
    if(archiveResolutionOwner===lock){archiveResolutionOwner=null;archiveResolving.value=''}
  }
}

function open() {
  authorizedDraftChat.value=''
  readViewGeneration++
  readInFlight.clear()
  stop()
  conversationLoader.cancel()
  picker.value = ''
  choices.value = []
  nextChoicePage.value=null
  keyword.value = ''
  more.value = false
  error.value = ''
  pendingSendNotice.value = ''
  pendingCleanup.value={ids:new Set(),overflow:false}
  resetArchiveReview()
  quickPage.value = false
  conversation.value = {}
  messages.value = []
  hasOlder.value = false
  loadingOlder.value = false
  initialLoaded.value = false
  lastMessageId.value = 0
  oldestFetchedMessageId=null
  lastRead = undefined

  const chatId = String(route.value.chatId || '')
  const viewOwner=readViewGeneration
  if(!readOnly.value&&chatId)void ensureDraftOwner()
  void Promise.resolve(load(true)).then(() => {
    if (readViewGeneration===viewOwner && draftConversationAuthorized.value && chatId && String(route.value.chatId || '') === chatId) {
      return reconcilePendingSends(chatId)
    }
  })
  start()
}

// Clear permission synchronously, even if route A→B→A is batched before
// Vue's regular load watcher. Never render the previous chat's draft while
// the new conversation is waiting for its authorization response.
watch(() => [route.value.chatId, route.value.readOnly], ()=>{authorizedDraftChat.value=''}, {flush:'sync'})
watch(() => [route.value.chatId, route.value.readOnly], open)

onMounted(() => {
  open()
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('scroll', readPresentedTail, { passive: true })
  window.addEventListener('resize', readPresentedTail)
})

onBeforeUnmount(() => {
  authorizedDraftChat.value=''
  readViewGeneration++
  readInFlight.clear()
  stop()
  conversationLoader.cancel()
  document.removeEventListener('visibilitychange', visibility)
  window.removeEventListener('scroll', readPresentedTail)
  window.removeEventListener('resize', readPresentedTail)
})
</script>

