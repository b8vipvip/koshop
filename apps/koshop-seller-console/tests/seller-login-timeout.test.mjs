import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('seller login preserves response-body timeout failures', () => {
  const source = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8')
  assert.match(source, /const data=await readJsonWithTimeout\(r,\{\}\);if\(hasTotp\(data\)\)/)
  assert.doesNotMatch(source, /const data=await r\.json\(\)\.catch\(\(\)=>\(\{\}\)\)/)
})
