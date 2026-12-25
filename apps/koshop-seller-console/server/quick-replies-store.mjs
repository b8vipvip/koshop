import { createHash, randomUUID } from 'node:crypto'
import { createJsonFileStore } from './json-file-store.mjs'
import { QUICK_REPLIES_MAX_ITEMS as MAX_ITEMS, QUICK_REPLIES_MAX_CONTENT_LENGTH as MAX_CONTENT_LENGTH, QUICK_REPLIES_MAX_ID_LENGTH, QUICK_REPLIES_IMPORT_MAX_BYTES } from './quick-replies-contract.mjs'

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

// A strong content validator is scoped to the exact phrase ID and text.
// It does not require a storage migration. Identical content restored under
// the same ID intentionally has the same validator (not a generation token).
function revision(item) {
  return '"qr-'+createHash('sha256').update(JSON.stringify([item.id,item.content])).digest('hex')+'"'
}
function libraryRevision(items) {
  return '"qr-library-'+createHash('sha256').update(JSON.stringify(items.map(item=>[item.id,item.content]))).digest('hex')+'"'
}
function verifyExpectedRevision(item, expected) {
  if(expected!==undefined&&revision(item)!==expected)
    throw Object.assign(Error('快捷短语已变更，请刷新后核对再操作'),{status:412})
}
function validateExpectedRevision(expected) {
  if(expected!==undefined&&(typeof expected!=='string'||!/^"qr-[a-f0-9]{64}"$/.test(expected)))
    throw Object.assign(Error('快捷短语版本标识无效'),{status:400})
}

export function createQuickRepliesStore(file, { io } = {}) {
  const fileStore = createJsonFileStore(file, { fileMode: 0o600, directoryMode: 0o700, io, maxBytes:QUICK_REPLIES_IMPORT_MAX_BYTES })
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

  function mutate(operation, authorize, verifyAuthority) {
    const task = mutationQueue.then(async () => {
      // A queued operation may outlive the authorized browser session.
      // Recheck after waiting for previous mutations and after the read.
      authorize?.()
      if(verifyAuthority)await verifyAuthority()
      authorize?.()
      const items = await readItems()
      authorize?.()
      const result = operation(items)
      // Recheck again immediately before the atomic replacement, after
      // the asynchronous temporary-file write and fsync have completed.
      await fileStore.write({ items }, { beforeCommit: authorize, beforeCommitAsync:verifyAuthority })
      return result
    })
    mutationQueue = task.catch(() => {})
    return task
  }

  async function list(keyword = '', rawLimit = null) {
    const query = String(keyword ?? '').trim().toLocaleLowerCase()
    if (query.length > 200) throw invalid('搜索关键词不能超过 200 个字符')
    if(rawLimit!==null&&(typeof rawLimit!=='string'||!/^[1-9][0-9]{0,2}$/.test(rawLimit)||Number(rawLimit)>MAX_ITEMS))
      throw invalid('快捷短语返回数量无效')
    const limit=rawLimit===null?MAX_ITEMS:Number(rawLimit)
    await mutationQueue
    const items = await readItems()
    if(!query)return items.slice(0,limit)
    const matches=[]
    for(const item of items){
      if(item.content.toLocaleLowerCase().includes(query)){
        matches.push(item)
        if(matches.length===limit)break
      }
    }
    return matches
  }

  function create(content, authorize, requestId, verifyAuthority) {
    // A new editor can retry its exact request after a lost acknowledgement.
    // Legacy callers still receive a distinct server-generated ID.
    if(requestId!==undefined&&(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)))
      throw invalid('快捷短语请求 ID 无效')
    const item = { id: requestId??randomUUID(), content: normalizeContent(content) }
    return mutate(items => {
      const existing=items.find(value=>value.id===item.id)
      if(existing){
        if(existing.content!==item.content)throw Object.assign(Error('快捷短语请求 ID 已用于不同内容，请重新加载核对'),{status:409})
        return existing
      }
      if (items.length >= MAX_ITEMS) throw invalid(`最多允许 ${MAX_ITEMS} 条快捷短语`)
      items.push(item)
      return item
    }, authorize, verifyAuthority)
  }

  function update(id, content, authorize, expectedRevision, verifyAuthority) {
    validateExpectedRevision(expectedRevision)
    const normalized = normalizeContent(content)
    return mutate(items => {
      const index = items.findIndex(item => item.id === id)
      if (index < 0) throw Object.assign(new Error('快捷短语不存在'), { status: 404 })
      verifyExpectedRevision(items[index],expectedRevision)
      items[index] = { id, content: normalized }
      return items[index]
    }, authorize, verifyAuthority)
  }

  function remove(id, authorize, expectedRevision, verifyAuthority) {
    validateExpectedRevision(expectedRevision)
    return mutate(items => {
      const index = items.findIndex(item => item.id === id)
      if (index < 0) throw Object.assign(new Error('快捷短语不存在'), { status: 404 })
      verifyExpectedRevision(items[index],expectedRevision)
      items.splice(index, 1)
      return true
    }, authorize, verifyAuthority)
  }

  function replace(input, authorize, expectedRevision, verifyAuthority) {
    if(expectedRevision!==undefined&&(typeof expectedRevision!=='string'||!/^"qr-library-[a-f0-9]{64}"$/.test(expectedRevision)))
      throw Object.assign(Error('快捷短语库版本标识无效'),{status:400})
    const normalized = normalizeImportedItems(input, { importing: true })
    return mutate(items => {
      if(expectedRevision!==undefined&&libraryRevision(items)!==expectedRevision)
        throw Object.assign(Error('快捷短语库已变更，请核对后重新导入'),{status:412})
      items.splice(0, items.length, ...normalized)
      return items
    }, authorize, verifyAuthority)
  }

  return { list, create, update, remove, replace, revision, libraryRevision }
}
