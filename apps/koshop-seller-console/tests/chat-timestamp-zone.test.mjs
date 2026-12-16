import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const { outputText } = ts.transpileModule(readFileSync(new URL('../src/utils/time.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
const exports = {}
new Function('exports', outputText)(exports)
const format = exports.formatBeijingDateTime

test('server Beijing minute text does not move when seller device timezone differs', () => {
  const previous = process.env.TZ
  try {
    for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Shanghai']) {
      process.env.TZ = zone
      assert.equal(format('12-15 09:10'), '12/15 09:10', zone)
      assert.equal(format('12-31 23:50'), '12/31 23:50', zone)
      assert.equal(format('01-01 00:10'), '01/01 00:10', zone)
    }
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})

test('explicit instants still convert to Beijing time and unparseable values remain readable', () => {
  const iso = '2026-12-15T01:10:00Z'
  assert.equal(format(iso), '12/15 09:10')
  assert.equal(format(new Date(iso)), '12/15 09:10')
  assert.equal(format(Date.parse(iso)), '12/15 09:10')
  assert.equal(format('2026-12-31T16:10:00Z'), '01/01 00:10')
  assert.equal(format(Date.parse('2026-12-31T16:10:00Z')), '01/01 00:10')
  assert.equal(format('unknown'), 'unknown')
})
