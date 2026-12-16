import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))

function compareVersions(left, right) {
  const a = String(left).split('.').map(Number)
  const b = String(right).split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] || 0) - (b[i] || 0)
    if (delta) return delta
  }
  return 0
}

test('seller build toolchain and audited transitive dependencies stay on patched versions', () => {
  const minimums = {
    'node_modules/vite': '7.3.8',
    'node_modules/@vitejs/plugin-vue': '6.1.1',
    'node_modules/vue': '3.5.42',
    'node_modules/@vue/server-renderer': '3.5.42',
    'node_modules/esbuild': '0.28.1',
    'node_modules/nanoid': '3.3.18',
    'node_modules/postcss': '8.5.23',
    'node_modules/source-map-js': '1.2.2',
  }

  for (const [path, minimum] of Object.entries(minimums)) {
    const actual = lock.packages[path]?.version
    assert.ok(actual, `missing locked package: ${path}`)
    assert.ok(compareVersions(actual, minimum) >= 0, `${path} must be >= ${minimum}; found ${actual}`)
  }
})
