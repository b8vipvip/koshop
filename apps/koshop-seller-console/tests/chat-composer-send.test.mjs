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

function searchFixture(){
 const source=readFileSync(new URL('../src/components/ChatComposer.vue',import.meta.url),'utf8').split('<script setup lang="ts">')[1].split('</script>')[0]
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
 const watchers=[],timers=new Map(),reads=[];let unmount,id=0
 const vue={ref:value=>({value}),watch:(...args)=>watchers.push(args[1]),onBeforeUnmount:fn=>unmount=fn}
 const state=new Function('require','exports','defineProps','defineEmits','defineExpose','window','setTimeout','clearTimeout','fetch',
  outputText+';return {text,suggestions}')(
  name=>name==='vue'?vue:{},{},()=>({draft:''}),()=>()=>{},()=>{},
  {setTimeout:(fn,ms)=>{const key=++id;timers.set(key,{fn,ms});return key}},()=>{},key=>timers.delete(key),
  (url,options)=>new Promise(resolve=>reads.push({url,options,resolve})))
 return {...state,reads,timers,unmount:()=>unmount(),change:value=>{state.text.value=value;watchers.at(-1)(value)},fire:ms=>{
  const pair=[...timers].find(([,v])=>v.ms===ms);assert.ok(pair);timers.delete(pair[0]);pair[1].fn()
 }}
}
test('quick suggestions request only five results and immediately discard stale search work',async()=>{
 const v=searchFixture()
 v.suggestions.value=[{id:'old',content:'old reply'}]
 v.change('common')
 assert.deepEqual(v.suggestions.value,[])
 v.fire(180)
 assert.match(v.reads[0].url,/limit=5/)
 v.change('next')
 assert.equal(v.reads[0].options.signal.aborted,true)
 v.fire(180)
 v.reads[1].resolve(new Response(JSON.stringify({ok:true,items:[{id:'new',content:'new reply'}]})))
 await new Promise(resolve=>setImmediate(resolve))
 v.reads[0].resolve(new Response(JSON.stringify({ok:true,items:[{id:'old',content:'old reply'}]})))
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(v.suggestions.value,[{id:'new',content:'new reply'}])
 v.change('x'.repeat(201))
 assert.deepEqual(v.suggestions.value,[])
 assert.equal([...v.timers.values()].some(x=>x.ms===180),false)
})
test('closing a composer cancels its active suggestion request and cannot apply late data',async()=>{
 const v=searchFixture()
 v.change('search');v.fire(180);v.unmount()
 assert.equal(v.reads[0].options.signal.aborted,true)
 v.reads[0].resolve(new Response(JSON.stringify({ok:true,items:[{id:'late',content:'late'}]})))
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(v.suggestions.value,[])
})


test('a malformed oversized response or stalled suggestion body is discarded within its own budget',async()=>{
 const v=searchFixture()
 v.change('common');v.fire(180)
 v.reads[0].resolve(new Response(JSON.stringify({ok:true,items:[{id:'bad',content:'would be visible'}],padding:'x'.repeat(65537)})))
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(v.suggestions.value,[])
 v.change('stall');v.fire(180)
 let cancelled=false
 v.reads[1].resolve(new Response(new ReadableStream({cancel(){cancelled=true}})))
 await new Promise(resolve=>setImmediate(resolve))
 v.fire(5000)
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(cancelled,true)
 assert.equal(v.reads[1].options.signal.aborted,true)
 assert.deepEqual(v.suggestions.value,[])
})
