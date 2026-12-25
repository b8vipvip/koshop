// Per-page, per-chat draft ownership. Never persist the message text in a
// second store. Durable request IDs remain authoritative for unknown outcomes.
export function createSellerTextDraftReceipts(){
  const revisions=new Map(),owners=new Map(),confirmed=new Map(),persistenceFences=new Set()
  let persistenceOverflow=false,dirtyOverflow=false
  let composition=null
  const dirty=new Set()
  const fenceKey=(id,scope,requestId)=>JSON.stringify([String(id),scope,requestId])
  let sequence=0
  const key=id=>String(id)
  const put=(map,id,value)=>{
    map.delete(id);map.set(id,value)
    while(map.size>256)map.delete(map.keys().next().value)
  }
  const revision=id=>{
    const chat=key(id)
    if(!revisions.has(chat))put(revisions,chat,++sequence)
    return revisions.get(chat)
  }
  return {
    revision,
    edit(id){
      const chat=key(id);put(revisions,chat,++sequence)
      if(dirty.size<256||dirty.has(chat))dirty.add(chat)
      else dirtyOverflow=true
    },
    loaded(){dirty.clear();dirtyOverflow=false;composition=null},
    // One active composer per page. Starting IME is not itself an edit:
    // cancellation must still let the exact original receipt retire its draft.
    beginComposition(id,scope,generation,token){composition={chat:key(id),scope,generation,token}},
    endComposition(token){if(composition?.token===token)composition=null},
    isComposing(id,scope,generation){return Boolean(composition&&composition.chat===key(id)&&composition.scope===scope&&composition.generation===generation)},
    markPersisted(id,rev){if(revision(id)===rev)dirty.delete(key(id))},
    needsPersistence(id){return dirtyOverflow||dirty.has(key(id))},
    notConfirmed(id,rev){return confirmed.get(key(id))!==rev},
    markPersistenceFence(id,scope,requestId){
      const key=fenceKey(id,scope,requestId)
      if(persistenceFences.size<256||persistenceFences.has(key))persistenceFences.add(key)
      else persistenceOverflow=true
    },
    hasPersistenceFence(id,scope,requestId){return persistenceOverflow||persistenceFences.has(fenceKey(id,scope,requestId))},
    clearPersistenceFence(id,scope,requestId){persistenceFences.delete(fenceKey(id,scope,requestId))},
    remember(id,scope,requestId,rev,content){
      if(confirmed.get(key(id))===rev)return false
      put(owners,key(id),{scope,requestId,revision:rev,content});return true
    },
    retry(id,scope,rev,content){
      const owner=owners.get(key(id))
      return owner?.scope===scope&&owner.revision===rev&&owner.content===content?owner.requestId:null
    },
    known(id,scope){
      const owner=owners.get(key(id))
      return owner?.scope===scope?owner:null
    },
    forget(id,scope,requestId){
      const chat=key(id),owner=owners.get(chat)
      if(owner?.scope===scope&&owner.requestId===requestId)owners.delete(chat)
    },
    settle(id,scope,requestId,content,draft){
      const chat=key(id),owner=owners.get(chat)
      const matches=owner?.scope===scope&&owner.requestId===requestId
      if(matches&&owner.content!==content)return 'mismatch'
      if(matches){
        owners.delete(chat)
        if(owner.revision===revision(id)&&draft.trim()===content){
          put(confirmed,chat,owner.revision);return 'clear-draft'
        }
        return 'clear-token' // user has edited, never erase their new draft
      }
      // After reload there is no evidence that this same-content draft
      // belongs to the receipt. Preserve both draft and token so an explicit
      // retry reuses the old request rather than accidentally sending anew.
      return draft.trim()===content?'retain-token':'clear-token'
    },
  }
}
