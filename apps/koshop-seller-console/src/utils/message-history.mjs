export function mergeMessages(existing = [], incoming = []) {
  const byId = new Map()
  for (const message of existing) {
    if (message?.id !== undefined && message?.id !== null) byId.set(String(message.id), message)
  }
  for (const message of incoming) {
    if (message?.id !== undefined && message?.id !== null) byId.set(String(message.id), message)
  }
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id))
}

export function latestMessageId(items = []) {
  let latest = 0
  for (const item of items) {
    const id = Number(item?.id)
    if (Number.isSafeInteger(id) && id > latest) latest = id
  }
  return latest
}
