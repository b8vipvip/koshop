import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function fixture(readResponse = { ok:true, items: [] }) {
  const src = readFileSync(new URL('../src/components/QuickRepliesPage.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const writes = []
  const fetch = (url, options) => options
    ? new Promise(resolve => writes.push({
        url, options, resolve: (ok = true, bodyOk = ok) => resolve({ ok, json: async () => ({ ok:bodyOk, message: '旧请求失败' }) }),
      }))
    : Promise.resolve({ ok: true, json: async () => readResponse })
  const vue = { ref: value => ({ value }), onMounted() {}, onBeforeUnmount() {} }
  const state = new Function('require', 'exports', 'defineEmits', 'fetch',
    outputText + '\nreturn { editing, editError, begin, save, importReplies, notice, replies, load };')(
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

test('the UI can re-import its own version 1 export and accepts a legacy array', async()=>{
  for(const payload of [{version:1,items:[{id:'stable-id',content:'short reply'}]},['legacy reply']]){
    const view=fixture()
    const input={value:'selected',files:[{text:async()=>JSON.stringify(payload)}]}
    const imported=view.importReplies({target:input})
    await Promise.resolve()
    assert.equal(view.writes.length,1)
    assert.deepEqual(JSON.parse(view.writes[0].options.body),{items:Array.isArray(payload)?payload:payload.items})
    view.writes[0].resolve()
    await imported
    assert.equal(view.notice.value,'导入成功')
    assert.equal(input.value,'')
  }
})
test('invalid export shape never invokes the destructive replace endpoint',async()=>{
  for(const payload of [{version:2,items:[]},{version:1,items:{}},{items:[]} ,null]){
    const view=fixture(),input={value:'selected',files:[{text:async()=>JSON.stringify(payload)}]}
    const imported=view.importReplies({target:input})
    await Promise.resolve()
    for(const write of view.writes)write.resolve(false)
    await imported
    assert.equal(view.writes.length,0)
    assert.match(view.notice.value,/导入失败/)
    assert.equal(input.value,'')
  }
})
test('HTTP success without explicit operation success preserves the current editor',async()=>{
  const view=fixture()
  view.begin({id:'a/b?c#d',content:'needed draft'})
  const saving=view.save()
  assert.equal(view.writes[0].url,'/api/koshop-seller/quick-replies/a%2Fb%3Fc%23d')
  view.writes[0].resolve(true,false)
  await saving
  assert.equal(view.editing.value.content,'needed draft')
  assert.equal(view.editError.value,'旧请求失败')
})

test('malformed list success cannot replace the previous displayed phrases',async()=>{
 const view=fixture({ok:true,items:{unexpected:'shape'}})
 view.replies.value=[{id:'old',content:'known phrase'}]
 await view.load()
 assert.deepEqual(view.replies.value,[{id:'old',content:'known phrase'}])
 assert.match(view.notice.value,/响应无效/)
})
