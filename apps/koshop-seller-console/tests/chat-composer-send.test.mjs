import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function fixture(draft = '') {
  const source = readFileSync(new URL('../src/components/ChatComposer.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const emitted = []
  let exposed
  const vue = { ref: value => ({ value }), watch() {}, onBeforeUnmount() {} }
  const require = name => name === 'vue' ? vue : {}
  const defineProps = () => ({ draft })
  const defineEmits = () => (event, ...args) => emitted.push({ event, args })
  const defineExpose = value => { exposed = value }
  new Function('require', 'exports', 'defineProps', 'defineEmits', 'defineExpose', 'setTimeout',
    outputText) (
    require, {}, defineProps, defineEmits, defineExpose, () => {},
  )
  return { ...exposed, emitted, draft }
}

test('failed sends keep the draft, duplicate sends are blocked, successful sends clear it', () => {
  const composer = fixture()
  composer.replace('需要保留的消息草稿')
  composer.send()
  assert.equal(composer.emitted.length, 1)
  assert.equal(composer.emitted[0].event, 'send')

  composer.send()
  assert.equal(composer.emitted.length, 1, 'a pending send cannot be duplicated')

  composer.emitted[0].args[1](false)
  composer.send()
  assert.equal(composer.emitted.length, 2, 'failed acknowledgement keeps the draft available')

  composer.emitted[1].args[1](true)
  composer.send()
  assert.equal(composer.emitted.length, 2, 'successful acknowledgement clears the draft')
})

test('composer restores a parent draft and emits each edit synchronously', () => {
  const source = readFileSync(new URL('../src/components/ChatComposer.vue', import.meta.url), 'utf8')
  assert.ok(source.includes("const text = ref(props.draft || '')"))
  assert.ok(source.includes("watch(text, value => emit('draftChange', value), { flush: 'sync' })"))
})
