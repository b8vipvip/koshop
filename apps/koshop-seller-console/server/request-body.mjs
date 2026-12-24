export async function readBodyLimited(stream, maxBytes, declaredLength = 0) {
  const limit = Math.max(0, Number(maxBytes) || 0)
  const declared = Number(declaredLength || 0)
  if (Number.isFinite(declared) && declared > limit) {
    throw Object.assign(new Error('请求内容过大'), { status: 413 })
  }

  const chunks = []
  let total = 0
  let exceeded = false
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > limit) {
      exceeded = true
      chunks.length = 0
      continue
    }
    if (!exceeded) chunks.push(buffer)
  }

  if (exceeded) throw Object.assign(new Error('请求内容过大'), { status: 413 })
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
