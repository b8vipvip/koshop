// The originating File, not its compressed derivative, defines the durable
// pending request identity. Abort the native read on close/account change;
// WebCrypto itself cannot be cancelled, so discard any late digest.
const HASH_TIMEOUT_MS = 15000
const MAX_SOURCE_BYTES = 50 * 1024 * 1024
export function assertSellerSourceFile(file) {
  if(!Number.isSafeInteger(file?.size)||file.size<1)throw Error('文件大小无效，本次文件尚未提交。')
  if(file.size>MAX_SOURCE_BYTES)throw Error('原始文件不能超过 50MB，本次文件尚未提交。')
}
export function assertSellerPreparedFile(file,type) {
  if(!Number.isSafeInteger(file?.size)||file.size<1)throw Error('文件大小无效，本次文件尚未提交。')
  if(type!=='image'&&type!=='video')throw Error('文件类型无效，本次文件尚未提交。')
  const max=type==='image'?10:50
  if(file.size>max*1024*1024)throw Error(`${type==='image'?'图片':'视频'}不能超过 ${max}MB，本次文件尚未提交。`)
}
const cancelled = () => new DOMException('文件校验已取消', 'AbortError')
const timedOut = () => new DOMException('文件校验超时，本次文件尚未提交，请重新选择文件。', 'TimeoutError')

function readSource(file, signal, createReader) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const reader = createReader()
    const cleanup = () => {
      reader.removeEventListener('load', onLoad)
      reader.removeEventListener('error', onError)
      reader.removeEventListener('abort', onReaderAbort)
      signal.removeEventListener('abort', onCancel)
    }
    const onLoad = () => {
      cleanup()
      if (!(reader.result instanceof ArrayBuffer) || reader.result.byteLength !== file.size) {
        reject(Error('文件读取不完整，本次文件尚未提交。'))
      } else resolve(reader.result)
    }
    const onError = () => { cleanup(); reject(Error('文件读取失败，本次文件尚未提交。')) }
    const onReaderAbort = () => { cleanup(); reject(cancelled()) }
    const onCancel = () => {
      cleanup()
      reject(signal.reason)
      // Release native file I/O rather than merely ignoring its completion.
      if (reader.readyState === 1) {
        try { reader.abort() } catch {}
      }
    }
    reader.addEventListener('load', onLoad)
    reader.addEventListener('error', onError)
    reader.addEventListener('abort', onReaderAbort)
    signal.addEventListener('abort', onCancel, { once: true })
    if (signal.aborted) { onCancel(); return }
    try { reader.readAsArrayBuffer(file) } catch (error) { cleanup(); reject(error) }
  })
}

function digestSource(bytes, signal, digest) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const cleanup = () => signal.removeEventListener('abort', onCancel)
    const onCancel = () => { cleanup(); reject(signal.reason) }
    signal.addEventListener('abort', onCancel, { once: true })
    try {
      // Attach both completion handlers even after cancellation to consume a
      // late WebCrypto rejection. No late result can resume the upload.
      Promise.resolve(digest(bytes)).then(
        value => { cleanup(); resolve(value) },
        error => { cleanup(); reject(error) }
      )
    } catch (error) { cleanup(); reject(error) }
    if (signal.aborted) onCancel()
  })
}

export async function sha256SellerChatFile(file, parent, {
  timeoutMs = HASH_TIMEOUT_MS,
  createReader = () => new FileReader(),
  digest = globalThis.crypto?.subtle ? bytes => globalThis.crypto.subtle.digest('SHA-256', bytes) : undefined,
} = {}) {
  if (parent?.aborted) throw cancelled()
  assertSellerSourceFile(file)
  if(typeof digest!=='function')throw Error('浏览器文件校验不可用，本次文件尚未提交。')
  const controller = new AbortController()
  const signal = controller.signal
  const onParentAbort = () => controller.abort(cancelled())
  const deadline = performance.now() + timeoutMs
  const check = () => {
    if (parent?.aborted) onParentAbort()
    if (!signal.aborted && performance.now() >= deadline) controller.abort(timedOut())
    if (signal.aborted) throw signal.reason
  }
  parent?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => controller.abort(timedOut()), timeoutMs)
  try {
    check()
    const bytes = await readSource(file, signal, createReader)
    check()
    const hash = await digestSource(bytes, signal, digest)
    check()
    if (!(hash instanceof ArrayBuffer) || hash.byteLength !== 32) throw Error('文件校验失败，本次文件尚未提交。')
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort', onParentAbort)
  }
}
