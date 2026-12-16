export function mergePublicChatMessages(existing = [], incoming = []) {
  const byId = new Map()
  for (const message of [...existing, ...incoming]) {
    if (message?.id === undefined || message?.id === null) continue
    byId.set(String(message.id), message)
  }
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id))
}

export function latestPublicChatMessageId(messages = []) {
  return messages.reduce((latest, message) => Math.max(latest, Number(message?.id) || 0), 0)
}
