export function mergeHistoryConversations(existing = [], incoming = []) {
  const byId = new Map()
  for (const item of [...existing, ...incoming]) {
    if (item?.id === undefined || item?.id === null) continue
    byId.set(String(item.id), item)
  }
  return [...byId.values()].sort((a, b) => Number(b.id) - Number(a.id))
}
