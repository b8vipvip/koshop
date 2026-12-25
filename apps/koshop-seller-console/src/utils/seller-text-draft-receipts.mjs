// Per-page, per-chat draft ownership. Never persist the message text in a
// second store. Durable request IDs remain authoritative for unknown outcomes.
export function createSellerTextDraftReceipts(){
  const revisions=new Map(),owners=new Map(),confirmed=new Map()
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
    edit(id){put(revisions,key(id),++sequence)},
    notConfirmed(id,rev){return confirmed.get(key(id))!==rev},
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
