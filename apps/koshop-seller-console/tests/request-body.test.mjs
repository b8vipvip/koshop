import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { readBodyLimited, readJsonLimited } from '../server/request-body.mjs'

test('reads a bounded request body and preserves bytes', async () => {
  const body = await readBodyLimited(Readable.from([Buffer.from('hello'), Buffer.from(' world')]), 11, 0)
  assert.equal(body.toString(), 'hello world')
})

test('rejects declared oversized uploads before consuming the stream', async () => {
  await assert.rejects(
    readBodyLimited(Readable.from([]), 10, 11),
    error => error.status === 413
  )
})

test('rejects chunked bodies that exceed the limit without buffering the excess', async () => {
  await assert.rejects(
    readBodyLimited(Readable.from([Buffer.alloc(8), Buffer.alloc(8)]), 10, 0),
    error => error.status === 413
  )
})

test('parses JSON, treats an empty body as an empty object, and rejects malformed JSON', async () => {
  assert.deepEqual(await readJsonLimited(Readable.from(['{"ok":true}']), 100), { ok: true })
  assert.deepEqual(await readJsonLimited(Readable.from([]), 100), {})
  await assert.rejects(
    readJsonLimited(Readable.from(['{bad']), 100),
    error => error.status === 400
  )
})

test('rejects non-object JSON and invalid UTF-8 without changing object or body-limit behavior', async () => {
  for (const raw of ['null', '[]', '[{}]', 'true', '42', '"text"']) {
    await assert.rejects(readJsonLimited(Readable.from([raw]), 100), error => error.status === 400, raw)
  }
  await assert.rejects(
    readJsonLimited(Readable.from([Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d])]), 100),
    error => error.status === 400
  )
  assert.deepEqual(await readJsonLimited(Readable.from(['{"message":"你好"}']), 100), { message: '你好' })
  await assert.rejects(readJsonLimited(Readable.from(['{"ok":true}']), 5), error => error.status === 413)
})
