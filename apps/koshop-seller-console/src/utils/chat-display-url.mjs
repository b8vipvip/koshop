const invalidText = /[\\\u0000-\u0020\u007f]/
export function safeSellerChatURL(value) {
  if (typeof value!=='string'||!value||value.length>2048||invalidText.test(value)||value.startsWith('//')) return ''
  if (value.startsWith('/')) return value
  if (!/^https?:\/\//i.test(value)) return ''
  try {
    const url=new URL(value)
    if (!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password) return ''
    return value
  } catch { return '' }
}
export function safeSellerDetailPath(kind,id) {
  if (!['products','orders'].includes(kind)) return ''
  if (typeof id==='number') {
    if (!Number.isSafeInteger(id)||id<=0) return ''
    id=String(id)
  }
  if (typeof id!=='string'||!id||id.length>128||id==='.'||id==='..'||/[\\/\u0000-\u0020\u007f]/.test(id)) return ''
  try { return '/'+kind+'/'+encodeURIComponent(id) } catch { return '' }
}
