import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { getConversationDraft, loadConversationDrafts, persistConversationDrafts, setConversationDraft } from '../src/utils/conversation-drafts.mjs'

test('drafts stay isolated by conversation and can be cleared independently', () => {
  let drafts = setConversationDraft({}, 'chat-a', 'A 的未发送内容')
  drafts = setConversationDraft(drafts, 'chat-b', 'B 的未发送内容')

  assert.equal(getConversationDraft(drafts, 'chat-a'), 'A 的未发送内容')
  assert.equal(getConversationDraft(drafts, 'chat-b'), 'B 的未发送内容')

  drafts = setConversationDraft(drafts, 'chat-a', '')
  assert.equal(getConversationDraft(drafts, 'chat-a'), '')
  assert.equal(getConversationDraft(drafts, 'chat-b'), 'B 的未发送内容')
})

test('draft storage is bounded and evicts the oldest inactive conversation', () => {
  let drafts = {}
  for (let id = 1; id <= 101; id++) {
    drafts = setConversationDraft(drafts, id, `draft-${id}`)
  }

  assert.equal(Object.keys(drafts).length, 100)
  assert.equal(getConversationDraft(drafts, 1), '')
  assert.equal(getConversationDraft(drafts, 2), 'draft-2')
  assert.equal(getConversationDraft(drafts, 101), 'draft-101')
})

test('message detail binds the composer to the active conversation draft', () => {
  const page = readFileSync(new URL('../src/pages/MessageDetailPage.vue', import.meta.url), 'utf8')
  assert.ok(page.includes(':key="String(route.chatId || \'\')"'))
  assert.ok(page.includes(':draft="currentDraft"'))
  assert.ok(page.includes('@draft-change="saveDraft(route.chatId, $event)"'))
  assert.ok(page.includes('const currentDraft = computed(() => getConversationDraft('))
})


class DraftStorage {
  values = new Map()
  getItem(key) { return this.values.get(key) ?? null }
  setItem(key, value) { this.values.set(key, value) }
  removeItem(key) { this.values.delete(key) }
}

test('conversation drafts survive reload through bounded persistent storage', () => {
  const storage = new DraftStorage()
  let drafts = setConversationDraft({}, 'chat-persist', '断线后需要继续确认的回复')
  assert.equal(persistConversationDrafts(drafts, storage), true)
  const afterReload = loadConversationDrafts(storage)
  assert.equal(getConversationDraft(afterReload, 'chat-persist'), '断线后需要继续确认的回复')
  drafts = setConversationDraft(afterReload, 'chat-persist', '')
  persistConversationDrafts(drafts, storage)
  assert.equal(getConversationDraft(loadConversationDrafts(storage), 'chat-persist'), '')
})


test('conversation drafts are isolated by seller username', () => {
  const storage = new DraftStorage()
  const alice = setConversationDraft({}, 'chat-shared', 'Alice 的未发送内容')
  const bob = setConversationDraft({}, 'chat-shared', 'Bob 的未发送内容')
  persistConversationDrafts(alice, storage, 'alice')
  persistConversationDrafts(bob, storage, 'bob')
  assert.equal(getConversationDraft(loadConversationDrafts(storage, 'alice'), 'chat-shared'), 'Alice 的未发送内容')
  assert.equal(getConversationDraft(loadConversationDrafts(storage, 'bob'), 'chat-shared'), 'Bob 的未发送内容')
})
