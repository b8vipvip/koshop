import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function fixture() {
  const src = readFileSync(new URL('../src/components/QuickRepliesPage.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const writes = []
  const fetch = (url, options) => options
    ? new Promise(resolve => writes.push({
        url, options, resolve: (ok = true) => resolve({ ok, json: async () => ({ message: '旧请求失败' }) }),
      }))
    : Promise.resolve({ ok: true, json: async () => ({ items: [] }) })
  const vue = { ref: value => ({ value }), onMounted() {}, onBeforeUnmount() {} }
  const state = new Function('require', 'exports', 'defineEmits', 'fetch',
    outputText + '\nreturn { editing, editError, begin, save };')(
    name => name === 'vue' ? vue : {}, {}, () => {}, fetch,
  )
  return { ...state, writes }
}

test('an old save does not close the replacement editor or apply a stale error', async () => {
  for (const success of [true, false]) {
    const view = fixture()
    view.begin({ id: 'a', content: 'phrase A' })
    const save = view.save()
    view.editing.value = null
    view.begin({ id: 'b', content: 'unsaved phrase B' })
    view.writes[0].resolve(success)
    await save
    assert.deepEqual(view.editing.value, { id: 'b', content: 'unsaved phrase B' })
    assert.equal(view.editError.value, '')
  }
})

test('repeated save sends once and successful current completion closes that editor', async () => {
  const view = fixture()
  view.begin({ id: 'a', content: 'phrase A' })
  const first = view.save()
  const second = view.save()
  assert.equal(view.writes.length, 1)
  assert.equal(view.writes[0].options.method, 'PUT')
  assert.equal(JSON.parse(view.writes[0].options.body).content, 'phrase A')
  view.writes[0].resolve()
  await Promise.all([first, second])
  assert.equal(view.editing.value, null)
})
