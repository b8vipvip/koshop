import assert from 'node:assert/strict'
import test from 'node:test'
import { isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'

test('timeouts, upstream 5xx, network failures, and malformed success bodies are uncertain', () => {
  assert.equal(isUncertainMessageRequest({ timedOut: true, errorName: 'AbortError' }), true)
  assert.equal(isUncertainMessageRequest({ status: 504 }), true)
  assert.equal(isUncertainMessageRequest({ status: 500 }), true)
  assert.equal(isUncertainMessageRequest({ errorName: 'TypeError' }), true)
  assert.equal(isUncertainMessageRequest({ status: 200, responseParsed: false }), true)
})

test('definitive 4xx failures and route-change aborts are not marked uncertain', () => {
  assert.equal(isUncertainMessageRequest({ status: 400, errorName: 'Error' }), false)
  assert.equal(isUncertainMessageRequest({ status: 422, errorName: 'Error' }), false)
  assert.equal(isUncertainMessageRequest({ errorName: 'AbortError' }), false)
  assert.equal(isUncertainMessageRequest({ status: 200, responseParsed: true }), false)
})

test('uncertain outcomes tell the seller to inspect the current conversation before retrying', () => {
  assert.match(uncertainMessageRequestText('发送'), /先刷新并检查当前会话消息记录/)
  assert.match(uncertainMessageRequestText('卡片发送'), /如果已出现，请勿重发/)
  assert.match(uncertainMessageRequestText('图片上传'), /确认未出现后再重试/)
})
