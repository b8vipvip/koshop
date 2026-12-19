const CLIENT_ERROR_MESSAGES = new Map([
  [400, '请求参数无效'],
  [401, '上游服务认证失败'],
  [403, '无权执行此操作'],
  [404, '请求的资源不存在'],
  [409, '请求发生冲突'],
  [413, '请求内容过大'],
  [422, '请求内容无法处理'],
  [429, '请求过于频繁']
]);

const SAFE_DETAIL_STATUSES = new Set([409, 422]);

export function mapUpstreamHttpStatus(status) {
  const code = Number(status);
  return Number.isInteger(code) && code >= 400 && code < 500 ? code : 502;
}

export function mapDujiaoResponseStatus(httpStatus, businessStatus) {
  const http = Number(httpStatus);
  const business = Number(businessStatus);
  if (http === 401 || business === 401) return 401;
  if (Number.isInteger(http) && http >= 500) return 502;
  if (Number.isInteger(http) && http >= 400 && http < 500) return http;
  if (Number.isInteger(business) && business >= 400 && business < 500) return business;
  return 422;
}

export function safeUpstreamErrorMessage(status, payload, fallback = '上游服务暂时不可用') {
  const code = Number(status);
  if (SAFE_DETAIL_STATUSES.has(code)) {
    const raw = payload && (payload.message || payload.msg);
    if (typeof raw === 'string' && raw.trim()) {
      return raw.replace(/[\\u0000-\\u001f\\u007f]/g, ' ').slice(0, 240);
    }
  }
  return CLIENT_ERROR_MESSAGES.get(code) || fallback;
}
