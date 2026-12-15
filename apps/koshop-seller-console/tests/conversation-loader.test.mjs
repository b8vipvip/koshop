import assert from 'node:assert/strict'
import test from 'node:test'
import { createConversationLoader } from '../src/utils/conversation-loader.mjs'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function response(data, ok = true) {
  return { ok, json: async () => data }
}

test('late responses from a previous buyer cannot replace the current conversation', async () => {
  const requests = []
  const loader = createConversationLoader((url, options) => {
    const pending = deferred()
    requests.push({ url, signal: options.signal, ...pending })
    return pending.promise
  })

  const oldLoad = loader.load('buyer-a')
  const currentLoad = loader.load('buyer-b')
  assert.equal(requests.length, 4)
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[1].signal.aborted, true)

  requests[2].resolve(response({ conversation: { buyerName: 'Buyer B' } }))
  requests[3].resolve(response({ items: [{ id: 'b-message' }], pagination: { hasOlder: true, nextAfterId: 42 } }))
  const current = await currentLoad
  assert.equal(current.chatId, 'buyer-b')
  assert.equal(current.conversation.buyerName, 'Buyer B')
  assert.deepEqual(current.messages, [{ id: 'b-message' }])
  assert.deepEqual(current.messagePagination, { hasOlder: true, nextAfterId: 42 })
  assert.match(requests[1].url, /messages\\?limit=50$/)

  requests[0].resolve(response({ conversation: { buyerName: 'Buyer A' } }))
  requests[1].resolve(response({ items: [{ id: 'a-private-message' }] }))
  assert.equal(await oldLoad, null)
})

test('does not start duplicate loads for the same chat and cancels on unmount', async () => {
  const requests = []
  const loader = createConversationLoader((url, options) => {
    const pending = deferred()
    requests.push({ url, signal: options.signal, ...pending })
    return pending.promise
  })

  const load = loader.load('buyer-a')
  assert.equal(await loader.load('buyer-a'), null)
  assert.equal(requests.length, 2)
  loader.cancel()
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[1].signal.aborted, true)
  requests[0].resolve(response({ conversation: { buyerName: 'Buyer A' } }))
  requests[1].resolve(response({ items: [] }))
  assert.equal(await load, null)
})

test('a stale failure after a chat switch is ignored', async () => {
  const requests = []
  const loader = createConversationLoader((url, options) => {
    const pending = deferred()
    requests.push({ url, signal: options.signal, ...pending })
    return pending.promise
  })

  const oldLoad = loader.load('buyer-a')
  const currentLoad = loader.load('buyer-b')
  requests[2].resolve(response({ conversation: { buyerName: 'Buyer B' } }))
  requests[3].resolve(response({ items: [] }))
  assert.equal((await currentLoad).chatId, 'buyer-b')
  requests[0].reject(new Error('old buyer network error'))
  requests[1].reject(new Error('old buyer network error'))
  assert.equal(await oldLoad, null)
})
