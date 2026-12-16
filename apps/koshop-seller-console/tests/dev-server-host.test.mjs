import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('seller Vite dev and preview servers bind to loopback by default', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.scripts.dev.includes('--host 127.0.0.1'))
  assert.ok(pkg.scripts.preview.includes('--host 127.0.0.1'))
  assert.ok(!pkg.scripts.dev.includes('0.0.0.0'))
  assert.ok(!pkg.scripts.preview.includes('0.0.0.0'))
})
