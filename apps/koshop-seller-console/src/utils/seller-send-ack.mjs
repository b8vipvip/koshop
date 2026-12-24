import { safeSellerChatURL } from './chat-display-url.mjs'

// A 2xx success flag without a real seller message is not a commit proof.
// The backend idempotency ledger returns the canonical LHC message on replay.
export function isCommittedSellerMessage(message, action, expected) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false
  const id = message.id
  const validId = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id))
  if (!validId || message.sender !== 'seller' || typeof message.content !== 'string'
    || !['text', 'image', 'video', 'file', 'product_card', 'order_card'].includes(message.type)) return false
  if (action === undefined) return true
  if (action === 'text') return message.type === 'text' && (!expected || message.content === expected.content)
  if (action === 'card') {
    if (!['product_card','order_card'].includes(message.type) || !message.card || typeof message.card !== 'object' || Array.isArray(message.card) || message.card.koshopType !== message.type) return false
    const key=message.type === 'product_card'?'productId':'orderId'
    const exactId=value=>typeof value==='string'&&value?value:Number.isSafeInteger(value)&&value>0?String(value):''
    const id=exactId(message.card[key])
    return Boolean(id) && (!expected || expected.koshopType===message.type && id===exactId(expected[key]))
  }
  if (action === 'media') {
    if (!['image','video','file'].includes(message.type) || !safeSellerChatURL(message.url)
      || typeof message.fileName!=='string'||!message.fileName || !Number.isSafeInteger(message.size)||message.size<=0) return false
    return !expected || message.type===expected.type && message.fileName===expected.fileName && message.size===expected.size
  }
  return false
}
