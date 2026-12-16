import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { computed } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

const source = (file) => ts.transpileModule(
  fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm, ''),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText

const app = new Function('computed', 'useRoute', 'useAppStore', source('App.vue') + '\nreturn hideTopNav.value')
const nav = new Function('computed', 'useRoute', 'useI18n', 'useCartStore', 'useAppStore',
  source('components/MobileBottomNav.vue') + '\nreturn [showBottomNav.value, isActive("/"), isActive("/products")]')
const back = new Function('computed', 'useRoute', 'useRouter',
  source('components/MobilePageBackButton.vue') + '\nreturn showBackButton.value')

const component = {}
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { name: 'home', path: '/', component },
    { name: 'products', path: '/products', component },
    { name: 'product-detail', path: '/products/:slug', component },
    { name: 'about', path: '/about', component },
    { name: 'notice', path: '/notice', component, meta: { hideTopNav: true } },
  ],
})

function read(path) {
  const route = router.resolve(path)
  const useRoute = () => route
  return {
    name: route.name,
    hiddenByLayout: app(computed, useRoute, () => ({})),
    nav: nav(computed, useRoute, () => ({ t: value => value }), () => ({ totalItems: 0 }), () => ({})),
    back: back(computed, useRoute, () => router),
  }
}

test('terminal slash keeps the real resolved storefront route navigation unchanged', () => {
  const products = { name: 'products', hiddenByLayout: false, nav: [true, false, true], back: false }
  assert.deepEqual(read('/products'), products)
  assert.deepEqual(read('/products/?source=synthetic'), products)
  assert.deepEqual(read('/about/'), read('/about'))
  assert.deepEqual(read('/'), { name: 'home', hiddenByLayout: false, nav: [true, true, false], back: false })
  const detail = read('/products/sample/')
  assert.equal(detail.name, 'product-detail')
  assert.equal(detail.hiddenByLayout, true)
  assert.equal(detail.nav[0], false)
  assert.equal(detail.back, true)
  assert.equal(read('/notice/').hiddenByLayout, true)
})
