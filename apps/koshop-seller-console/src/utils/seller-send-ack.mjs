// A 2xx success flag without a real seller message is not a commit proof.
// The backend idempotency ledger returns the canonical LHC message on replay.
export function isCommittedSellerMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false
  const id = message.id
  const validId = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id))
  return validId && message.sender === 'seller' && typeof message.content === 'string'
    && ['text', 'image', 'video', 'file', 'product_card', 'order_card'].includes(message.type)
}
