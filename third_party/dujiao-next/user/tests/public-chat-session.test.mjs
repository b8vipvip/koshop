import assert from 'node:assert/strict'
import test from 'node:test'
import { publicChatSessionKey } from '../src/utils/publicChatSession.mjs'

test('authenticated chat sessions are isolated by buyer account', () => {
  assert.notEqual(publicChatSessionKey(101), publicChatSessionKey(202))
  assert.equal(publicChatSessionKey('101'), publicChatSessionKey(101))
})

test('guest chat session uses a separate key from every authenticated account', () => {
  assert.equal(publicChatSessionKey(null), 'koshop_public_chat:guest')
  assert.notEqual(publicChatSessionKey(null), publicChatSessionKey(101))
})
