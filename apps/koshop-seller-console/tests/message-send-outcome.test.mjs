import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'

function fixture(fetchImpl, timedOut = false) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function send(')
  const end = source.indexOf('async function upload(', start)
  assert.ok(start >= 0 && end > start, 'send implementation must be present')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = { value: { chatId: 'chat-a' } }
  const error = { value: '' }
  const outcomes = []
  const operation = { controller: new AbortController(), timedOut: () => timedOut, finish() {} }
  const beginOperation = () => operation
  const appendMessages = () => {}
  const send = new Function('route', 'error', 'beginOperation', 'appendMessages', 'fetch',
    'isUncertainMessageRequest', 'uncertainMessageRequestText',
    outputText + '; return send')(
    route, error, beginOperation, appendMessages, fetchImpl,
    isUncertainMessageRequest, uncertainMessageRequestText,
  )
  return { send, route, error, outcomes }
}

test('a client timeout retains the draft and clearly warns that send outcome is unknown', async () => {
  const view = fixture(async () => { throw new DOMException('aborted', 'AbortError') }, true)
  await view.send('保留的回复', success => view.outcomes.push(success))
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /发送结果尚未确认/)
  assert.match(view.error.value, /检查当前会话消息记录/)
})

test('an upstream 504 is not presented as a definitive message rejection', async () => {
  const view = fixture(async () => ({
    ok: false,
    status: 504,
    json: async () => ({ ok: false, message: '上游客服服务响应超时' }),
  }))
  await view.send('保留的回复', success => view.outcomes.push(success))
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /发送结果尚未确认/)
})

test('a 2xx response without the API success flag is treated as uncertain', async () => {
  const view = fixture(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: 'response body missing the success flag' }),
  }))
  await view.send('保留的回复', success => view.outcomes.push(success))
  assert.deepEqual(view.outcomes, [false])
  assert.match(view.error.value, /发送结果尚未确认/)
})

test('a definitive 4xx rejection keeps its server error and a route-change abort stays silent', async () => {
  const rejected = fixture(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, message: '消息内容不能为空' }),
  }))
  await rejected.send(' ', success => rejected.outcomes.push(success))
  assert.equal(rejected.error.value, '消息内容不能为空')

  let rejectRequest
  const switched = fixture(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
  const pending = switched.send('旧会话回复', success => switched.outcomes.push(success))
  switched.route.value = { chatId: 'chat-b' }
  rejectRequest(new DOMException('route changed', 'AbortError'))
  await pending
  assert.equal(switched.error.value, '')
  assert.deepEqual(switched.outcomes, [false])
})
