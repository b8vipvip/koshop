export async function fetchWithTimeout(fetchImpl, input, init = {}, timeoutMs = 15000) {
  const timeout = Number(timeoutMs)
  const boundedTimeout = Number.isFinite(timeout) ? Math.min(300000, Math.max(1000, timeout)) : 15000
  try {
    const timeoutSignal=AbortSignal.timeout(boundedTimeout)
    const signal=init.signal?AbortSignal.any([init.signal,timeoutSignal]):timeoutSignal
    // The configured API endpoint is the boundary for seller credentials,
    // operator authority and write payloads. Never follow a redirected
    // request, even to the same origin: 307/308 can replay the operation.
    return await fetchImpl(input, { ...init, signal, redirect: 'error' })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw Object.assign(new Error('上游客服服务响应超时'), { status: 504, code: 'UPSTREAM_TIMEOUT' })
    }
    throw error
  }
}

const DEFAULT_UPSTREAM_RESPONSE_BYTES = 32 * 1024 * 1024
const MAX_UPSTREAM_RESPONSE_BYTES = 128 * 1024 * 1024
const responseTooLarge = () => Object.assign(new Error('上游服务响应过大，请缩小查询范围'), {
  status: 502, code: 'UPSTREAM_RESPONSE_TOO_LARGE',
})
const bodyTimedOut = error => error?.status === 504 || error?.code === 'UPSTREAM_TIMEOUT'
  || error?.name === 'TimeoutError' || error?.name === 'AbortError'
const bodyTimeoutError = () => Object.assign(new Error('上游客服服务响应超时'), {
  status: 504, code: 'UPSTREAM_TIMEOUT',
})

export async function readTextWithTimeout(response, maxBytes = DEFAULT_UPSTREAM_RESPONSE_BYTES) {
  const requested = Number(maxBytes)
  const limit = Number.isSafeInteger(requested) && requested > 0
    ? Math.min(requested, MAX_UPSTREAM_RESPONSE_BYTES) : DEFAULT_UPSTREAM_RESPONSE_BYTES
  try {
    // Reject oversized declared responses before consuming the body, and
    // enforce the actual decoded bytes for chunked/compressed HTTP responses.
    const declared = response.headers?.get?.('content-length')
    if(typeof declared==='string'&&/^\d+$/.test(declared)&&Number(declared)>limit) {
      void response.body?.cancel?.().catch(()=>{})
      throw responseTooLarge()
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      const value=await response.text()
      if(Buffer.byteLength(value,'utf8')>limit)throw responseTooLarge()
      return value
    }
    const reader=response.body.getReader()
    // Grow one contiguous byte buffer geometrically, rather than retaining
    // a potentially unbounded number of tiny chunks/strings.
    let bytes=Buffer.alloc(0)
    let total=0
    try {
      while(true){
        const {done,value}=await reader.read()
        if(done)break
        const next=total+value.byteLength
        if(next>limit){
          bytes=Buffer.alloc(0)
          void reader.cancel().catch(()=>{})
          throw responseTooLarge()
        }
        if(next>bytes.length){
          const grown=Buffer.allocUnsafe(Math.min(limit,Math.max(8192,bytes.length*2,next)))
          bytes.copy(grown,0,0,total)
          bytes=grown
        }
        Buffer.from(value.buffer,value.byteOffset,value.byteLength).copy(bytes,total)
        total=next
      }
      return new TextDecoder().decode(bytes.subarray(0,total))
    }finally{reader.releaseLock()}
  }catch(error){
    if(bodyTimedOut(error))throw bodyTimeoutError()
    throw error
  }
}

// Go product, order and owner IDs are uint values, not IEEE-754 numbers. The
// native JSON reviver source preserves the token before rounding. Keep
// small integer IDs numeric; invalid or out-of-range numeric IDs are
// explicitly invalid, never replaced with another owner's identity.
export function nativeDujiaoIdReviver(key, value, context) {
  if (!['id', 'ID', 'user_id', 'buyer_id'].includes(key) || typeof value !== 'number') return value
  const source = context?.source
  // Older runtimes without source support retain the existing fail-closed
  // behavior for unsafe numbers. Never manufacture a decimal from one.
  if (typeof source !== 'string') return Number.isSafeInteger(value) && value >= 0 ? value : null
  if (!/^(0|[1-9][0-9]*)$/.test(source) || source.length > 20 ||
      (source.length === 20 && source > '18446744073709551615')) return null
  return Number.isSafeInteger(value) ? value : source
}

export async function readJsonWithTimeout(response, fallback = null, maxBytes = DEFAULT_UPSTREAM_RESPONSE_BYTES, reviver) {
  try {
    // Native Fetch responses expose a stream; keep the json() fallback for
    // compatible non-stream response implementations and empty bodies.
    return response.body&&typeof response.body.getReader==='function'
      ? JSON.parse(await readTextWithTimeout(response,maxBytes),reviver)
      : await response.json()
  } catch (error) {
    if (bodyTimedOut(error)) throw bodyTimeoutError()
    if (error?.code === 'UPSTREAM_RESPONSE_TOO_LARGE') throw error
    return fallback
  }
}
