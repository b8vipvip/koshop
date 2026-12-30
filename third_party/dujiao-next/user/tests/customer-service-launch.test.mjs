import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const button = read('../src/components/CustomerServiceButton.vue')
const overlay = read('../src/components/CustomerChatOverlay.vue')
const app = read('../src/App.vue')
const home = read('../src/views/Home.vue')

test('buyer customer-service control dispatches the event consumed by the global overlay', () => {
  assert.match(button, /new CustomEvent\('koshop:open-chat',\s*\{\s*detail:\s*auth\.user\s*\}\)/)
  assert.match(overlay, /addEventListener\('koshop:open-chat',\s*show\)/)
  assert.match(overlay, /removeEventListener\('koshop:open-chat',\s*show\)/)
  assert.match(app, /<CustomerChatOverlay\s*\/>/)
  assert.match(home, /<CustomerServiceButton/)
})

test('opening customer chat reveals the overlay, locks page scrolling and starts session loading', () => {
  const match = overlay.match(/const show\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)\n\}/)
  assert.ok(match, 'overlay must expose a show handler')
  const body = match[1]
  assert.match(body, /if\s*\(open\.value\)\s*return/)
  assert.match(body, /open\.value\s*=\s*true/)
  assert.match(body, /document\.body\.style\.overflow\s*=\s*'hidden'/)
  assert.match(body, /addViewportListeners\(\)/)
  assert.match(body, /void\s+start\(\)/)
})
