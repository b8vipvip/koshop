const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
function exactId(value,allowZero=false){
  const number=typeof value==='number'?value:typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)?Number(value):NaN
  return Number.isSafeInteger(number)&&(allowZero?number>=0:number>0)?number:null
}
/** Validate the actual PHP pagination contract without replacing an invalid page with an empty list. */
export function validateSellerMessagePage(data,{mode='latest',limit=50,cursor=0}={}){
  const fail=()=>{throw new Error('消息分页返回异常，请重试')}
  if (!['latest','older','newer'].includes(mode)||!Number.isSafeInteger(limit)||limit<1||limit>100
    ||!Number.isSafeInteger(cursor)||cursor<0||(mode==='older'&&cursor===0))fail()
  if (!isObject(data)||data.ok!==true||!Array.isArray(data.items)||data.items.length>limit||!isObject(data.pagination))fail()
  const p=data.pagination,ids=data.items.map(item=>isObject(item)?exactId(item.id):null)
  if(ids.some((id,i)=>id===null||(i>0&&id<=ids[i-1])))fail()
  if(p.mode!==mode||p.limit!==limit||typeof p.hasOlder!=='boolean'||typeof p.hasMore!=='boolean')fail()
  const first=ids[0]??null,last=ids.at(-1)??0
  if(mode==='newer'){
    if(p.hasOlder||p.nextBeforeId!==null||ids.some(id=>id<=cursor)
      ||exactId(p.nextAfterId,true)!==Math.max(cursor,last)||(p.hasMore&&ids.length!==limit))fail()
  } else {
    if(p.hasMore||(mode==='older'&&ids.some(id=>id>=cursor))
      ||(first===null?p.nextBeforeId!==null:exactId(p.nextBeforeId)!==first)
      ||exactId(p.nextAfterId,true)!==last||(p.hasOlder&&ids.length!==limit))fail()
  }
  return {items:data.items,pagination:p}
}
export function isSellerConversationReadDenied(status){
  return status===401||status===403||status===404
}
export function createConversationLoader(fetchImpl = (...args) => fetch(...args), {timeoutMs=20000} = {}) {
  let activeRequest

  async function load(chatId) {
    if (!chatId) return null
    if (activeRequest?.chatId === chatId) return null

    activeRequest?.controller.abort()
    const request = { chatId, controller: new AbortController() }
    activeRequest = request
    const options = { signal: request.controller.signal }
    let timedOut=false, failed=false
    let onAbort
    const abortPromise=new Promise((_,reject)=>{
      onAbort=()=>reject(new Error('conversation_load_aborted'))
      request.controller.signal.addEventListener('abort',onAbort,{once:true})
    })
    const timer=setTimeout(()=>{timedOut=true;request.controller.abort()},timeoutMs)

    try {
      const work=(async()=>{
        const read=async url=>{
          const response=await fetchImpl(url,options)
          // A definitive read denial is meaningful from its status alone.
          // Don't wait for the denied body or the sibling request to finish.
          if(!response.ok&&isSellerConversationReadDenied(response.status)){
            throw Object.assign(new Error('当前客服无权查看此会话'),{status:response.status})
          }
          return {response,data:await response.json()}
        }
        const [conversationResult,messagesResult]=await Promise.all([
          read(`/api/koshop-seller/messages/conversations/${encodeURIComponent(chatId)}`),
          read(`/api/koshop-seller/messages/conversations/${encodeURIComponent(chatId)}/messages?limit=50`),
        ])
        const {response:conversationResponse,data:conversationData}=conversationResult
        const {response:messagesResponse,data:messagesData}=messagesResult
        return {conversationResponse,messagesResponse,conversationData,messagesData}
      })()
      const {conversationResponse,messagesResponse,conversationData,messagesData}=await Promise.race([work,abortPromise])
      if (activeRequest !== request || request.controller.signal.aborted) return null
      if (!conversationResponse.ok||!messagesResponse.ok||!isObject(conversationData)||conversationData.ok!==true
          ||!isObject(conversationData.conversation)||exactId(conversationData.conversation.id)!==exactId(chatId)||exactId(chatId)===null) {
        throw new Error('会话响应与当前会话不匹配或加载失败，请重试')
      }
      const page=validateSellerMessagePage(messagesData)
      return {chatId,conversation:conversationData.conversation,messages:page.items,messagePagination:page.pagination}
    } catch (error) {
      failed=true
      if(activeRequest!==request)return null
      if(timedOut)throw new Error('消息加载超时，请重试')
      if(request.controller.signal.aborted)return null
      throw error
    } finally {
      clearTimeout(timer)
      request.controller.signal.removeEventListener('abort',onAbort)
      if(failed&&!request.controller.signal.aborted)request.controller.abort()
      if (activeRequest === request) activeRequest = undefined
    }
  }

  function cancel() {
    const request = activeRequest
    activeRequest = undefined
    request?.controller.abort()
  }

  return { load, cancel }
}
