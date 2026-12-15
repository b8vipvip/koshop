export async function fetchWithTimeout(fetchImpl, input, init = {}, timeoutMs = 15000) {
  const timeout = Number(timeoutMs)
  const boundedTimeout = Number.isFinite(timeout) ? Math.min(300000, Math.max(1000, timeout)) : 15000
  try {
    return await fetchImpl(input, { ...init, signal: AbortSignal.timeout(boundedTimeout) })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw Object.assign(new Error('上游客服服务响应超时'), { status: 504, code: 'UPSTREAM_TIMEOUT' })
    }
    throw error
  }
}
