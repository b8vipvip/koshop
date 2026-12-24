<template><section class="quick-replies-page"><header><button @click="$emit('close')"><ArrowLeft/></button><strong>快捷短语</strong><span/><button :disabled="importing || activeWrites>0" :aria-busy="importing" @click="picker?.click()">{{importing?'导入中…':'导入'}}</button><button :disabled="exporting" :aria-busy="exporting" @click="exportReplies">{{exporting?'导出中…':'导出'}}</button></header><div class="quick-search"><Search/><input v-model="keyword" placeholder="搜索快捷短语" @input="scheduleLoad"></div><div class="quick-toolbar"><button class="primary" @click="begin()"><Plus/>新增短语</button><span>{{replies.length}} 条</span></div><p v-if="notice" class="quick-notice">{{notice}}</p><div class="quick-list"><article v-for="q in replies" :key="q.id" @click="$emit('select',q.content)"><p>{{q.content}}</p><div><button @click.stop="begin(q)"><Pencil/></button><button class="danger" :disabled="importing || phraseBusy(q.id)" :aria-busy="phraseBusy(q.id)" @click.stop="remove(q.id,q.revision)"><Trash2/></button></div></article><p v-if="!replies.length" class="empty">没有匹配的快捷短语</p></div><div v-if="editing" class="quick-editor-mask"><form class="quick-editor" @submit.prevent="save"><h3>{{editing.id?'编辑短语':'新增短语'}}</h3><textarea v-model="editing.content" rows="6" placeholder="短语内容" autofocus/><p v-if="editError" class="error">{{editError}}</p><footer><button type="button" @click="editing=null">取消</button><button class="primary" :disabled="importing || phraseBusy(editing.id || editing.pendingCreate?.id)" :aria-busy="phraseBusy(editing.id || editing.pendingCreate?.id)">保存</button></footer></form></div><input ref="picker" :disabled="importing" hidden type="file" accept="application/json,.json" @change="importReplies"></section></template>
<script setup lang="ts">import{onBeforeUnmount,onMounted,ref}from'vue';import{ArrowLeft,Search,Plus,Pencil,Trash2}from'lucide-vue-next';import{QUICK_REPLIES_IMPORT_MAX_BYTES,QUICK_REPLIES_MAX_ITEMS,QUICK_REPLIES_MAX_CONTENT_LENGTH,QUICK_REPLIES_MAX_ID_LENGTH}from'../../server/quick-replies-contract.mjs';defineEmits(['close','select']);const replies=ref<any[]>([]),keyword=ref(''),editing=ref<any>(null),editError=ref(''),notice=ref(''),picker=ref<HTMLInputElement>(),importing=ref(false),activeWrites=ref(0);let disposed=false;async function api(url:string,options?:RequestInit){const r=await fetch(url,options);if(r.status===401||r.status===403||r.status===412){discardResponse(r);throw Object.assign(Error(r.status===401?'登录已过期，请重新登录':r.status===403?'没有操作快捷短语的权限':'快捷短语已变更，请刷新后核对'),{status:r.status})}const j=await readResponseJSON(r,options?.signal,r.ok&&url.endsWith('/import')?QUICK_REPLIES_IMPORT_MAX_BYTES:65536);if(!r.ok||j?.ok!==true)throw Object.assign(Error(typeof j?.message==='string'&&j.message?j.message:'操作失败'),{status:r.status});return j}let searchTimer:number|undefined,searchSequence=0
let listController:AbortController|undefined,exportController:AbortController|undefined,importController:AbortController|undefined
let importDispatched=false
function cancelImportPreparation(){if(!importDispatched)importController?.abort()}
const exporting=ref(false)
function cancelList(){
  if(searchTimer!==undefined){clearTimeout(searchTimer);searchTimer=undefined}
  listController?.abort()
}
function scheduleLoad(){
  cancelList()
  const sequence=++searchSequence
  searchTimer=window.setTimeout(()=>{searchTimer=undefined;void load(sequence)},180)
}
function discardResponse(response:Response){
  // Do not await a potentially stalled error body or expose old data.
  try{void response.body?.cancel().catch(()=>{})}catch{}
}
async function load(sequence=++searchSequence){
  if(disposed||sequence!==searchSequence)return false
  cancelList()
  const controller=new AbortController()
  listController=controller
  let timedOut=false
  let onAbort:()=>void
  const interrupted=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new DOMException('快捷短语读取已取消','AbortError'))
    controller.signal.addEventListener('abort',onAbort,{once:true})
  })
  const deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
  const current=()=>!disposed&&sequence===searchSequence&&listController===controller
  try{
    const result=await Promise.race([(async()=>{
      const r=await fetch('/api/koshop-seller/quick-replies?keyword='+encodeURIComponent(keyword.value.trim()),{signal:controller.signal})
      if(controller.signal.aborted){discardResponse(r);throw new DOMException('快捷短语读取已取消','AbortError')}
      if(r.status===401||r.status===403){
        discardResponse(r)
        throw Object.assign(Error(r.status===401?'登录已过期，请重新登录':'没有访问快捷短语的权限'),{status:r.status})
      }
      const j=await readResponseJSON(r,controller.signal,r.ok?QUICK_REPLIES_IMPORT_MAX_BYTES:65536)
      if(!r.ok||j?.ok!==true)throw Error(typeof j?.message==='string'&&j.message?j.message:'快捷短语读取失败')
      return j
    })(),interrupted])
    if(!current())return false
    if(!Array.isArray(result.items)||result.items.length>QUICK_REPLIES_MAX_ITEMS||
      result.items.some((q:any)=>!q||typeof q.id!=='string'||!q.id||typeof q.content!=='string'||!q.content.trim()||q.content.length>QUICK_REPLIES_MAX_CONTENT_LENGTH)||
      new Set(result.items.map((q:any)=>q.id)).size!==result.items.length)throw Error('快捷短语列表响应无效')
    replies.value=result.items;notice.value='';return true
  }catch(e:any){
    if(current()){
      if(e.status===401||e.status===403){replies.value=[];exportController?.abort();cancelImportPreparation()}
      notice.value=timedOut?'快捷短语读取超时，请重试。':e.message
    }
    return false
  }finally{
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort',onAbort!)
    if(listController===controller)listController=undefined
  }
}
function encodedReplyId(id:string){if(typeof id!=='string'||!id||id==='.'||id==='..')throw Error('快捷短语 ID 无效');return encodeURIComponent(id)}function validRevision(value:unknown):value is string{return typeof value==='string'&&/^"qr-[a-f0-9]{64}"$/.test(value)}
function begin(q?:any){editError.value='';editing.value={id:q?.id,content:q?.content||'',revision:validRevision(q?.revision)?q.revision:undefined}}const savesInFlight = new WeakSet<object>()
const savingIds=ref(new Set<string>()),deleting=ref(new Set<string>())
function phraseBusy(id?:string){return !!id&&(savingIds.value.has(id)||deleting.value.has(id))}
async function save() {
  const editor = editing.value
  if (!editor || disposed || savesInFlight.has(editor)) return
  if (importing.value) return editError.value='导入进行中，请等待完成。'
  const draft=editor.content.trim()
  if(!draft&&!editor.pendingCreate)return editError.value='短语内容不能为空'
  if(!editor.pendingCreate&&draft.length>QUICK_REPLIES_MAX_CONTENT_LENGTH)return editError.value='短语内容不能超过 2000 个字符'
  const editingExisting=Boolean(editor.id)
  if(editingExisting&&!validRevision(editor.revision))return editError.value='没有可核对的短语版本，请刷新或更新服务端后重新打开。'
  if(!editingExisting&&!editor.pendingCreate){
    if(typeof globalThis.crypto?.randomUUID!=='function')return editError.value='当前浏览器无法创建安全请求 ID，请升级后重试。'
    editor.pendingCreate={id:globalThis.crypto.randomUUID(),content:draft}
  }
  // If a prior create result is uncertain, reconcile the exact original
  // content/ID first. Editing the text does not silently start another create.
  const intended=editingExisting?{id:editor.id,content:draft,revision:editor.revision}:editor.pendingCreate
  if(phraseBusy(intended.id))return editError.value='此短语的其他操作仍在进行中，请等待完成。'
  const controller=new AbortController()
  let timedOut=false,onAbort:()=>void
  const interrupted=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new DOMException('快捷短语保存已取消','AbortError'))
    controller.signal.addEventListener('abort',onAbort,{once:true})
  })
  const deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
  savesInFlight.add(editor)
  savingIds.value.add(intended.id)
  activeWrites.value++
  editError.value=''
  try {
    const result=await Promise.race([
      api('/api/koshop-seller/quick-replies'+(editingExisting?'/'+encodedReplyId(intended.id):''),{
        method:editingExisting?'PUT':'POST',
        headers:{'content-type':'application/json',...(editingExisting?{'if-match':intended.revision}:{})},
        body:JSON.stringify({content:intended.content,...(editingExisting?{}:{requestId:intended.id})}),
        signal:controller.signal,
      }),interrupted
    ])
    clearTimeout(deadline)
    if(!result?.item||result.item.id!==intended.id||result.item.content!==intended.content||(editingExisting&&!validRevision(result.item.revision)))
      throw Error('保存结果未确认，请核对后重试。')
    if(!disposed&&editing.value===editor){
      if(!editingExisting){editor.id=intended.id;delete editor.pendingCreate}
      editor.revision=validRevision(result.item.revision)?result.item.revision:undefined
      if(editor.content.trim()===intended.content)editing.value=null
      else editError.value=editor.revision?'上一版已保存，当前修改尚未保存。':'上一版已保存，但缺少短语版本，请复制草稿、刷新后重新核对。'
    }
    if(!disposed)await load()
  }catch(e:any){
    if(!disposed&&(e.status===401||e.status===403)){searchSequence++;cancelList();exportController?.abort();cancelImportPreparation();replies.value=[]}
    if(!disposed&&editing.value===editor){
      const definite=Number.isInteger(e?.status)&&e.status>=400&&e.status<500
      editError.value=timedOut||!definite?'保存结果未确认，请核对后重试。':e.status===412?'短语已变更，草稿已保留。请复制草稿，取消后重新打开并核对当前版本。':e.message
      if(e.status===412)await load()
    }
  }finally{
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort',onAbort!)
    savesInFlight.delete(editor)
    savingIds.value.delete(intended.id)
    activeWrites.value--
  }
}
async function remove(id:string,revision?:string){
  if(disposed||importing.value||deleting.value.has(id))return
  if(savingIds.value.has(id)){notice.value='短语保存仍在进行中，请等待完成后删除。';return}
  if(!validRevision(revision)){notice.value='没有可核对的短语版本，请刷新或更新服务端后重试。';return}
  let url
  try{url='/api/koshop-seller/quick-replies/'+encodedReplyId(id)}catch(e:any){notice.value=e.message;return}
  if(!confirm('确定删除这条快捷短语吗？'))return
  deleting.value.add(id)
  activeWrites.value++
  const controller=new AbortController()
  let timedOut=false,onAbort:()=>void
  const interrupted=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new DOMException('快捷短语删除已取消','AbortError'))
    controller.signal.addEventListener('abort',onAbort,{once:true})
  })
  const deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
  try{
    const result=await Promise.race([api(url,{method:'DELETE',headers:{'if-match':revision},signal:controller.signal}),interrupted])
    clearTimeout(deadline)
    if(result.deletedId!==id)throw Error('删除结果未确认，请重新加载后核对。')
    if(!disposed){
      // The request is confirmed; reload authoritative data instead of
      // modifying a potentially newly filtered list based on an old row.
      await load()
    }
  }catch(e:any){
    if(!disposed){
      const definite=Number.isInteger(e?.status)&&e.status>=400&&e.status<500
      if(e.status===401||e.status===403){searchSequence++;cancelList();exportController?.abort();cancelImportPreparation();replies.value=[]}
      notice.value=timedOut||!definite?'删除结果未确认，请重新加载后核对。':e.message
      if(e.status===412){const sequence=searchSequence+1;await load();if(!disposed&&searchSequence===sequence)notice.value='短语已变更，请核对当前内容后重新选择删除。'}
    }
  }finally{
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort',onAbort!)
    deleting.value.delete(id)
    activeWrites.value--
  }
}
async function importReplies(e:Event) {
  const el=e.target as HTMLInputElement,file=el.files?.[0]
  if(!file)return
  if(importing.value||disposed){el.value='';return}
  if(activeWrites.value>0){notice.value='其他快捷短语操作尚未完成，请稍后导入。';el.value='';return}
  importing.value=true
  const controller=new AbortController()
  importController=controller;importDispatched=false
  let timedOut=false,onAbort:()=>void
  const interrupted=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new DOMException('导入已取消','AbortError'))
    controller.signal.addEventListener('abort',onAbort,{once:true})
  })
  let deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
  let dispatched=false,previewStarted=false
  try{
    if(typeof file.size==='number'&&file.size>QUICK_REPLIES_IMPORT_MAX_BYTES)
      throw Error('快捷短语导入文件过大（最多 7 MiB）')
    const raw=await Promise.race([file.text(),interrupted])
    clearTimeout(deadline)
    if(disposed||controller.signal.aborted)return
    if(new TextEncoder().encode(raw).byteLength>QUICK_REPLIES_IMPORT_MAX_BYTES)
      throw Error('快捷短语导入文件过大（最多 7 MiB）')
    const parsed=JSON.parse(raw)
    const items=Array.isArray(parsed)?parsed:parsed?.version===1&&Array.isArray(parsed.items)?parsed.items:null
    if(items===null)throw Error('文件必须为短语数组或版本 1 的快捷短语导出文件')
    if(items.length>QUICK_REPLIES_MAX_ITEMS)throw Error('最多允许 500 条快捷短语')
    const intended=items.map((q:any)=>{
      const content=typeof q==='string'?q:q?.content
      if(typeof content!=='string'||!content.trim()||content.trim().length>QUICK_REPLIES_MAX_CONTENT_LENGTH)
        throw Error('快捷短语必须为 1 至 2000 个字符的非空文本')
      return {content:content.trim(),id:typeof q?.id==='string'?q.id.trim():''}
    })
    const body=JSON.stringify({items})
    if(new TextEncoder().encode(body).byteLength>QUICK_REPLIES_IMPORT_MAX_BYTES)
      throw Error('快捷短语导入数据过大（最多 7 MiB）')
    if(disposed||controller.signal.aborted)return
    // Snapshot the authoritative library before showing the destructive
    // confirmation. The store compares this condition inside its write queue.
    previewStarted=true
    deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
    const preview=await Promise.race([api('/api/koshop-seller/quick-replies/import-preview',{
      signal:controller.signal,cache:'no-store'
    }),interrupted])
    clearTimeout(deadline)
    if(disposed||controller.signal.aborted)return
    if(typeof preview.revision!=='string'||!/^"qr-library-[a-f0-9]{64}"$/.test(preview.revision)||
      !Number.isInteger(preview.count)||preview.count<0||preview.count>QUICK_REPLIES_MAX_ITEMS)
      throw Error('未取得有效的短语库版本，请刷新或更新服务端后重试。')
    if(!confirm('导入将替换现有全部 '+preview.count+' 条快捷短语，确定继续吗？'))return
    dispatched=true;importDispatched=true
    deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},60000)
    const result=await Promise.race([api('/api/koshop-seller/quick-replies/import',{
      method:'POST',headers:{'content-type':'application/json','if-match':preview.revision},body,signal:controller.signal
    }),interrupted])
    clearTimeout(deadline)
    if(disposed)return
    if(!Array.isArray(result.items)||result.items.length!==intended.length||
      result.items.some((q:any,i:number)=>!q||typeof q.id!=='string'||!q.id||q.content!==intended[i].content||
        (intended[i].id&&q.id!==intended[i].id))||new Set(result.items.map((q:any)=>q.id)).size!==result.items.length)
      throw Error('导入结果未确认，请重新加载后核对。')
    const sequence=searchSequence+1
    const loaded=await load()
    if(!disposed&&searchSequence===sequence){
      if(loaded)notice.value='导入成功'
      else notice.value='导入已确认，但列表刷新失败：'+(notice.value||'请重新加载。')
    }
  }catch(e:any){
    if(!disposed&&(!controller.signal.aborted||timedOut)){
      const definite=Number.isInteger(e?.status)&&e.status>=400&&e.status<500
      if(e.status===401||e.status===403){searchSequence++;cancelList();exportController?.abort();replies.value=[]}
      if(dispatched&&e.status===412){
        const sequence=searchSequence+1
        await load()
        if(!disposed&&searchSequence===sequence)notice.value='短语库已变更，未执行导入，请核对后重新选择文件。'
      }else notice.value=dispatched&&!definite?'导入结果未确认，请重新加载后核对。':('导入失败：'+(timedOut?(previewStarted?'读取当前短语库超时':'读取文件超时'):e.message||'文件格式错误'))
    }
  }finally{
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort',onAbort!)
    if(importController===controller){importController=undefined;importDispatched=false}
    importing.value=false
    el.value=''
  }
}
async function readResponseText(r:Response,signal:AbortSignal|null|undefined,limit:number){
  if(signal?.aborted){discardResponse(r);throw new DOMException('快捷短语读取已取消','AbortError')}
  const size=r.headers.get('content-length')
  if(size!==null&&Number(size)>limit){discardResponse(r);throw Error('快捷短语响应过大')}
  if(!r.body)throw Error('快捷短语响应为空')
  const reader=r.body.getReader()
  const stop=()=>{try{void reader.cancel().catch(()=>{})}catch{}}
  signal?.addEventListener('abort',stop,{once:true})
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let total=0,raw='',complete=false
  try{
    while(true){
      const {value,done}=await reader.read()
      if(signal?.aborted)throw new DOMException('快捷短语读取已取消','AbortError')
      if(done)break
      total+=value.byteLength
      if(total>limit)throw Error('快捷短语响应过大')
      raw+=decoder.decode(value,{stream:true})
    }
    raw+=decoder.decode()
    complete=true
  }finally{
    signal?.removeEventListener('abort',stop)
    if(!complete)stop()
    reader.releaseLock()
  }
  return raw
}
async function readResponseJSON(r:Response,signal:AbortSignal|null|undefined,limit:number){
  const raw=await readResponseText(r,signal,limit)
  try{return JSON.parse(raw)}catch{throw Error('快捷短语响应格式无效')}
}
async function readExport(r:Response,signal:AbortSignal){
  if(signal.aborted){discardResponse(r);throw new DOMException('导出已取消','AbortError')}
  if(r.status===401||r.status===403){
    discardResponse(r)
    throw Object.assign(Error(r.status===401?'登录已过期，请重新登录':'没有导出快捷短语的权限'),{status:r.status})
  }
  if(!r.ok){discardResponse(r);throw Error('导出失败')}
  const raw=await readResponseText(r,signal,QUICK_REPLIES_IMPORT_MAX_BYTES)
  let data
  try{data=JSON.parse(raw)}catch{throw Error('导出文件格式无效')}
  if(data?.version!==1||!Array.isArray(data.items)||data.items.length>QUICK_REPLIES_MAX_ITEMS||
    data.items.some((q:any)=>!q||typeof q.id!=='string'||!q.id.trim()||q.id.length>QUICK_REPLIES_MAX_ID_LENGTH||
      typeof q.content!=='string'||!q.content.trim()||q.content.length>QUICK_REPLIES_MAX_CONTENT_LENGTH)||
    new Set(data.items.map((q:any)=>q.id)).size!==data.items.length)throw Error('导出文件格式无效')
  return raw
}
async function exportReplies(){
  if(disposed||exporting.value)return
  exporting.value=true
  const controller=new AbortController()
  exportController=controller
  let timedOut=false,onAbort:()=>void
  const interrupted=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new DOMException('导出已取消','AbortError'))
    controller.signal.addEventListener('abort',onAbort,{once:true})
  })
  const deadline=window.setTimeout(()=>{timedOut=true;controller.abort()},15000)
  try{
    const raw=await Promise.race([
      fetch('/api/koshop-seller/quick-replies/export',{signal:controller.signal}).then(r=>readExport(r,controller.signal)),
      interrupted
    ])
    if(disposed||controller.signal.aborted)return
    const a=document.createElement('a')
    const objectUrl=URL.createObjectURL(new Blob([raw],{type:'application/json'}))
    try{a.href=objectUrl;a.download='koshop-quick-replies.json';a.click()}
    finally{setTimeout(()=>URL.revokeObjectURL(objectUrl),1000)}
  }catch(e:any){
    if(!disposed&&(!controller.signal.aborted||timedOut)){
      if(e.status===401||e.status===403){
        searchSequence++;cancelList();cancelImportPreparation();replies.value=[]
      }
      notice.value=timedOut?'快捷短语导出超时，请重试。':e.message
    }
  }finally{
    clearTimeout(deadline)
    controller.signal.removeEventListener('abort',onAbort!)
    if(exportController===controller)exportController=undefined
    exporting.value=false
  }
}
onMounted(load);onBeforeUnmount(()=>{disposed=true;searchSequence++;cancelList();exportController?.abort();cancelImportPreparation()})</script>
