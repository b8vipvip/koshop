import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createJsonFileStore } from '../server/json-file-store.mjs'

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), 'koshop-session-store-'))
  const file = join(root, 'private', 'sessions.json')
  return { root, file, store: createJsonFileStore(file) }
}

test('creates a private store and atomically persists the complete session snapshot', async () => {
  const f = await fixture()
  try {
    assert.deepEqual(await f.store.read({}), {})
    const sessions = {}
    await Promise.all(Array.from({ length: 24 }, async (_, index) => {
      sessions[`session-${index}`] = { username: `seller-${index}`, expiresAt: 9999999999 }
      await f.store.write(sessions)
    }))

    const saved = await f.store.read({})
    assert.equal(Object.keys(saved).length, 24)
    assert.equal((await fs.stat(f.file)).mode & 0o777, 0o600)
    assert.equal((await fs.stat(join(f.root, 'private'))).mode & 0o777, 0o700)
    assert.deepEqual(await fs.readdir(join(f.root, 'private')), ['sessions.json'])
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('does not silently replace a corrupted session file with an empty store', async () => {
  const f = await fixture()
  try {
    await fs.mkdir(join(f.root, 'private'), { recursive: true })
    await fs.writeFile(f.file, '{invalid-json')
    await assert.rejects(f.store.read({}), SyntaxError)
    assert.equal(await fs.readFile(f.file, 'utf8'), '{invalid-json')
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})
