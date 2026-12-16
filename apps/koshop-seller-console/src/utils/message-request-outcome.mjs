export function isUncertainMessageRequest({
  timedOut = false,
  status,
  responseParsed = true,
  errorName = '',
} = {}) {
  if (timedOut) return true

  if (status !== undefined && status !== null && status !== '') {
    const code = Number(status)
    if (Number.isFinite(code)) {
      if (code >= 500) return true
      if (code >= 200 && code < 300 && !responseParsed) return true
      return false
    }
  }

  return Boolean(errorName && errorName !== 'AbortError')
}

export function uncertainMessageRequestText(action = '发送') {
  return `${action}结果尚未确认。请先刷新并检查当前会话消息记录；如果已出现，请勿重发；确认未出现后再重试。`
}
