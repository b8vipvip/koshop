export function publicChatSessionKey(userId) {
  const id = String(userId ?? '').trim()
  return id ? `koshop_public_chat:user:${id}` : 'koshop_public_chat:guest'
}
