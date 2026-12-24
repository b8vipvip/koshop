function oversizedBody(){
  return Object.assign(new Error('请求内容过大'), { status: 413, closeConnection: true })
}

export async function readBodyLimited(stream, maxBytes, declaredLength = 0) {
  const limit = Math.max(0, Number(maxBytes) || 0)
  const declared = Number(declaredLength || 0)
  if (Number.isFinite(declared) && declared > limit) {
    throw oversizedBody()
  }

  const chunks = []
  let total = 0
  // Stop at the byte limit instead of draining an unbounded chunked upload.
  // Preserve the IncomingMessage socket until the BFF sends its 413 with
  // Connection: close; the default Readable iterator would destroy it.
  const source = typeof stream.iterator === 'function' ? stream.iterator({ destroyOnReturn: false }) : stream
  for await (const chunk of source) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > limit) {
      chunks.length = 0
      throw oversizedBody()
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, total)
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
