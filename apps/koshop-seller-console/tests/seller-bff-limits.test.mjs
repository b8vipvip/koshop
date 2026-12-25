import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('seller BFF uses bounded JSON and upload readers plus upstream timeouts', () => {
  const server = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes('body=async(q,limit=jsonBodyMaxBytes)=>readJsonLimited(q,limit'))
  assert.ok(server.includes('body(req,quickRepliesImportMaxBytes)'))
  assert.ok(server.includes('readBodyWithBudget(req,lhcUploadMaxBytes'))
  assert.ok(server.includes('fetchWithTimeout(fetch,x'))
  assert.ok(server.includes('lhcUploadTimeoutMs'))
  assert.ok(server.includes('finally{upload.release()}'))
  assert.equal(server.includes('for await(const c of req)cs.push(c)'), false)
})
