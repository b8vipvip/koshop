import { randomUUID } from 'node:crypto'
import { createJsonFileStore } from './json-file-store.mjs'
import { QUICK_REPLIES_MAX_ITEMS as MAX_ITEMS, QUICK_REPLIES_MAX_CONTENT_LENGTH as MAX_CONTENT_LENGTH, QUICK_REPLIES_MAX_ID_LENGTH } from './quick-replies-contract.mjs'

const DEFAULT_REPLIES = ['您好，请问有什么可以帮您？']

function invalid(message) {
  return Object.assign(new Error(message), { status: 422 })
}

function normalizeContent(value) {
  if (typeof value !== 'string') throw invalid('短语内容必须是文本')
  const content = value.trim()
  if (!content) throw invalid('短语内容不能为空')
  if (content.length > MAX_CONTENT_LENGTH) throw invalid(`短语内容不能超过 ${MAX_CONTENT_LENGTH} 个字符`)
  return content
}

function normalizeImportedItems(input, { importing = false } = {}) {
  if (!Array.isArray(input)) throw invalid('导入数据必须是数组')
  if (input.length > MAX_ITEMS) throw invalid(`最多允许 ${MAX_ITEMS} 条快捷短语`)

  const ids = new Set()
  return input.map(value => {
    const content = normalizeContent(typeof value === 'string' ? value : value?.content)
    const id = typeof value?.id === 'string' && value.id.trim() ? value.id.trim() : randomUUID()
    // Dot segments are normalized away by URLs even when percent encoded.
    // Preserve readable old stores; do not introduce new unaddressable IDs.
    if ((importing && (id === '.' || id === '..')) || id.length > QUICK_REPLIES_MAX_ID_LENGTH || ids.has(id)) throw invalid('快捷短语 ID 无效或重复')
    if (importing) {
      // JSON can legally contain a lone UTF-16 surrogate, but the browser's
      // encodeURIComponent cannot address such an ID. Retain readable legacy
      // stores without silently reassigning IDs; reject new invalid imports.
      try { encodeURIComponent(id) } catch { throw invalid('快捷短语 ID 无效或重复') }
    }
    ids.add(id)
    return { id, content }
  })
}

export function createQuickRepliesStore(file, { io } = {}) {
  const fileStore = createJsonFileStore(file, { fileMode: 0o600, directoryMode: 0o700, io })
  let mutationQueue = Promise.resolve()
  let initializationQueue = Promise.resolve()

  function validateSaved(saved) {
    if (!Array.isArray(saved?.items)) {
      throw new Error('快捷短语存储文件格式损坏；为避免数据丢失，未自动重置')
    }
    if (saved.items.some(item => !item || typeof item.id !== 'string' || !item.id.trim())) {
      throw new Error('快捷短语存储文件缺少稳定 ID；为避免数据丢失，未自动重置')
    }
    return normalizeImportedItems(saved.items)
  }

  async function initializeIfMissing() {
    const task = initializationQueue.then(async () => {
      const saved = await fileStore.read(null)
      if (saved !== null) return validateSaved(saved)
      const initial = DEFAULT_REPLIES.map(content => ({ id: randomUUID(), content }))
      await fileStore.write({ items: initial })
      return initial
    })
    initializationQueue = task.catch(() => {})
    return task
  }

  async function readItems() {
    const saved = await fileStore.read(null)
    return saved === null ? initializeIfMissing() : validateSaved(saved)
  }

  function mutate(operation, authorize) {
    const task = mutationQueue.then(async () => {
      // A queued operation may outlive the authorized browser session.
      // Recheck after waiting for previous mutations and after the read.
      authorize?.()
      const items = await readItems()
      authorize?.()
      const result = operation(items)
      // Recheck again immediately before the atomic replacement, after
      // the asynchronous temporary-file write and fsync have completed.
      await fileStore.write({ items }, { beforeCommit: authorize })
      return result
    })
    mutationQueue = task.catch(() => {})
    return task
  }

  async function list(keyword = '') {
    await mutationQueue
    const query = String(keyword ?? '').trim().toLocaleLowerCase()
    if (query.length > 200) throw invalid('搜索关键词不能超过 200 个字符')
    const items = await readItems()
    return query ? items.filter(item => item.content.toLocaleLowerCase().includes(query)) : items
  }

  function create(content, authorize) {
    const item = { id: randomUUID(), content: normalizeContent(content) }
    return mutate(items => {
      if (items.length >= MAX_ITEMS) throw invalid(`最多允许 ${MAX_ITEMS} 条快捷短语`)
      items.push(item)
      return item
    }, authorize)
  }

  function update(id, content, authorize) {
    const normalized = normalizeContent(content)
    return mutate(items => {
      const index = items.findIndex(item => item.id === id)
      if (index < 0) throw Object.assign(new Error('快捷短语不存在'), { status: 404 })
      items[index] = { id, content: normalized }
      return items[index]
    }, authorize)
  }

  function remove(id, authorize) {
    return mutate(items => {
      const index = items.findIndex(item => item.id === id)
      if (index < 0) throw Object.assign(new Error('快捷短语不存在'), { status: 404 })
      items.splice(index, 1)
      return true
    }, authorize)
  }

  function replace(input, authorize) {
    const normalized = normalizeImportedItems(input, { importing: true })
    return mutate(items => {
      items.splice(0, items.length, ...normalized)
      return items
    }, authorize)
  }

  return { list, create, update, remove, replace }
}
