// Unique markers make confirmations monotonic: removing an observed marker
// cannot remove a new warning written in another tab with a different ID.
export function publicChatRetryWarningPrefix(scope) {
  return scope + ':uncertain-text-retry:'
}
export function listPublicChatRetryWarnings(storage, scope) {
  const prefix=publicChatRetryWarningPrefix(scope)
  const length=storage.length
  if (!Number.isSafeInteger(length)||length<0) throw new Error('Warning storage unavailable')
  const keys=new Set()
  for(let i=0;i<length;i++){
    const key=storage.key(i)
    if(typeof key==='string'&&key.startsWith(prefix)&&key.length>prefix.length)keys.add(key)
  }
  return [...keys]
}
export function recordPublicChatRetryWarning(storage, scope, marker) {
  if(typeof marker!=='string'||!marker||marker.length>128)throw new Error('Invalid retry warning marker')
  const key=publicChatRetryWarningPrefix(scope)+marker
  storage.setItem(key,'1')
  if(storage.getItem(key)!=='1')throw new Error('Retry warning not persisted')
  return key
}
export function clearObservedPublicChatRetryWarnings(storage, scope, keys) {
  const prefix=publicChatRetryWarningPrefix(scope)
  for(const key of keys){
    if(typeof key==='string'&&key.startsWith(prefix)&&key.length>prefix.length){
      storage.removeItem(key)
      if(storage.getItem(key)!==null)throw new Error('Retry warning not cleared')
    }
  }
}
