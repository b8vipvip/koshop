import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { isUncertainMessageRequest, uncertainMessageRequestText } from '../src/utils/message-request-outcome.mjs'

function fixture(fetchImpl, timedOut = false) {
  const source = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  const start = source.indexOf('async function upload(')
  const end = source.indexOf('function stopReads()', start)
  assert.ok(start >= 0 && end > start, 'upload implementation must be present')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const route = { value: { chatId: 'chat-a' } }
  const error = { value: '' }
  const operation = { controller: new AbortController(), timedOut: () => timedOut, finish() {} }
  const beginOperation = () => operation
  const appendMessages = () => {}
  const upload = new Function('route', 'error', 'beginOperation', 'appendMessages', 'fetch',
    'isUncertainMessageRequest', 'uncertainMessageRequestText', 'isImage', 'isVideo',
    'compressImage', 'getVideoThumbnail', 'FormData', outputText + '; return upload')(
    route, error, beginOperation, appendMessages, fetchImpl,
    isUncertainMessageRequest, uncertainMessageRequestText,
    file => file.name.endsWith('.png'), () => false,
    async file => file, async () => null, class FormDataFixture { append() {} },
  )
  return { upload, route, error }
}

test('a timed-out image upload reports an uncertain result and always releases the composer', async () => {
  let done = 0
  const view = fixture(async () => { throw new DOMException('aborted', 'AbortError') }, true)
  await view.upload({ name: 'buyer-proof.png' }, () => done++)
  assert.equal(done, 1)
  assert.match(view.error.value, /图片上传结果尚未确认/)
  assert.match(view.error.value, /如果已出现，请勿重发/)
})

test('a route-change abort during upload does not show a false timeout warning', async () => {
  let done = 0
  let rejectRequest
  const view = fixture(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
  const pending = view.upload({ name: 'buyer-proof.png' }, () => done++)
  await new Promise(setImmediate)
  assert.equal(typeof rejectRequest, 'function')
  view.route.value = { chatId: 'chat-b' }
  rejectRequest(new DOMException('route changed', 'AbortError'))
  await pending
  assert.equal(done, 1)
  assert.doesNotMatch(view.error.value, /结果尚未确认/)
})
