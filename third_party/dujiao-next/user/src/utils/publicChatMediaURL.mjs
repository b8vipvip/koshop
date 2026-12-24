const invalidText = /[\\\u0000-\u0020\u007f]/
export function safePublicChatMediaURL(value) {
  if (typeof value!=='string'||!value||value.length>2048||invalidText.test(value)||value.startsWith('//')) return ''
  if (value.startsWith('/')) return value
  if (!/^https?:\/\//i.test(value)) return ''
  try {
    const url=new URL(value)
    if (!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password) return ''
    return value
  } catch { return '' }
}
