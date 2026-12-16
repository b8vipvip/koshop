import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../src/router.ts', import.meta.url), 'utf8')

test('history list route is distinct from a conversation detail route', () => {
  assert.ok(source.indexOf("path.value==='/messages/history'") < source.indexOf('path.value.match('))
  assert.match(source, /isHistoryList:true/)
  assert.match(source, /readOnly:match\?\.\[2\]==='\/history'/)
  assert.match(source, /primaryPaths=\[[^\]]*'\/messages\/history'/)
})
