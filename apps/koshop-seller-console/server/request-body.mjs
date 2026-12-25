function oversizedBody(){
  return Object.assign(new Error('请求内容过大'), { status: 413, closeConnection: true })
}

function exhaustedUploadBudget(){
  return Object.assign(new Error('上传服务繁忙，请稍后重试'), {
    status: 503, code: 'BFF_UPLOAD_BUFFER_BUSY', closeConnection: true,
  })
}

// Per-process accounting for owned upload buffer capacities. Growth reserves
// the new allocation before allocating and releases the old one after copy,
// so even the transient two-buffer peak is bounded. Releases are idempotent.
export function createRequestBufferBudget(maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('invalid request buffer budget')
  let used = 0
  return Object.freeze({
    get limitBytes(){ return maxBytes },
    get usedBytes(){ return used },
    acquire(bytes){
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxBytes - used) throw exhaustedUploadBudget()
      used += bytes
      let active = true
      return () => { if (active) { active = false; used -= bytes } }
    },
  })
}

const noop = () => {}

async function readBufferedRequest(stream, maxBytes, declaredLength = 0, budget = null) {
  const requested = Number(maxBytes)
  const limit = Number.isSafeInteger(requested) && requested >= 0 ? requested : 0
  const declared = Number(declaredLength || 0)
  if (Number.isFinite(declared) && declared > limit) throw oversizedBody()
  let bytes = Buffer.alloc(0), total = 0, release = noop
  // Do not keep one reference per tiny chunk or copy an array of all chunks
  // on completion. Keep a geometrically grown contiguous buffer instead.
  // Preserve the IncomingMessage socket for early HTTP 413/503 responses.
  const source = typeof stream.iterator === 'function' ? stream.iterator({ destroyOnReturn: false }) : stream
  try {
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const next = total + buffer.length
      if (next > limit) throw oversizedBody()
      if (next > bytes.length) {
        const capacity = Math.min(limit, Math.max(8192, bytes.length * 2, next))
        const nextRelease = budget ? budget.acquire(capacity) : noop
        let grown
        try { grown = Buffer.allocUnsafe(capacity); bytes.copy(grown, 0, 0, total) }
        catch (error) { nextRelease(); throw error }
        release()
        release = nextRelease
        bytes = grown
      }
      buffer.copy(bytes, total)
      total = next
    }
    return { body: bytes.subarray(0, total), release }
  } catch (error) {
    release()
    throw error
  }
}

export async function readBodyLimited(stream, maxBytes, declaredLength = 0) {
  const result = await readBufferedRequest(stream, maxBytes, declaredLength)
  return result.body
}

// Caller must release after upstream dispatch/response or failure, not when
// input reading alone finishes. An early read error already releases.
export async function readBodyWithBudget(stream, maxBytes, declaredLength, budget) {
  return readBufferedRequest(stream, maxBytes, declaredLength, budget)
}

export async function readJsonLimited(stream, maxBytes = 1048576, declaredLength = 0) {
  const buffer = await readBodyLimited(stream, maxBytes, declaredLength)
  if (!buffer.length) return {}
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TypeError('JSON request must be an object')
    }
    return parsed
  } catch {
    throw Object.assign(new Error('请求 JSON 格式无效'), { status: 400 })
  }
}
