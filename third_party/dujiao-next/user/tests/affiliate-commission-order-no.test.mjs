import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const component = readFileSync(new URL('../src/views/personal/AffiliatePanel.vue', import.meta.url), 'utf8')

test('affiliate commission history renders the API order reference', () => {
  const row = component.match(/<tr v-for="item in commissions"[^>]*>([\s\S]*?)<\/tr>/)?.[1] || ''
  assert.match(row, /\{\{\s*item\.order_no\s*\|\|\s*'-'\s*\}\}/)
  assert.doesNotMatch(row, /<td[^>]*>\s*-\s*<\/td>/)
})
