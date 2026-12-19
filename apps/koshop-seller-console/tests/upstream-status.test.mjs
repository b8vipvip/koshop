import assert from 'node:assert/strict';
import {
  mapDujiaoResponseStatus,
  mapUpstreamHttpStatus,
  safeUpstreamErrorMessage
} from '../server/upstream-status.mjs';

for (const status of [400, 401, 403, 404, 409, 413, 422, 429]) {
  assert.equal(mapUpstreamHttpStatus(status), status, `HTTP ${status} must be preserved`);
}
for (const status of [200, 301, 500, 502, 503, 504]) {
  assert.equal(mapUpstreamHttpStatus(status), 502, `HTTP ${status} must not be exposed as a client error`);
}
assert.equal(mapDujiaoResponseStatus(401, 0), 401);
assert.equal(mapDujiaoResponseStatus(200, 403), 403);
assert.equal(mapDujiaoResponseStatus(200, 409), 409);
assert.equal(mapDujiaoResponseStatus(200, 0), 422);
assert.equal(mapDujiaoResponseStatus(503, 0), 422 === 0 ? 0 : 502);
assert.equal(safeUpstreamErrorMessage(409, { message: '幂等键对应不同请求内容' }), '幂等键对应不同请求内容');
assert.equal(safeUpstreamErrorMessage(422, { message: '字段校验失败' }), '字段校验失败');
assert.equal(safeUpstreamErrorMessage(403, { message: 'SQL password=secret' }), '无权执行此操作');
assert.equal(safeUpstreamErrorMessage(500, { message: 'stack trace with credentials' }), '上游服务暂时不可用');
assert.equal(safeUpstreamErrorMessage(409, { message: 'a'.repeat(500) }).length, 240);
assert.equal(safeUpstreamErrorMessage(409, { message: 'line\nsecret' }), 'line secret');

console.log('PASS upstream error status mapping and safe error messages.');
