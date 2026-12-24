import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const { outputText } = ts.transpileModule(readFileSync(new URL('../src/utils/chatMedia.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

function fixture(failure) {
  const allocations = []
  const revocations = []
  class Image extends EventTarget {
    naturalWidth = 640
    naturalHeight = 480
    set src(value) {
      assert.equal(value, 'blob:synthetic')
      queueMicrotask(() => this.dispatchEvent(new Event(failure === 'decode' ? 'error' : 'load')))
    }
  }
  const url = {
    createObjectURL(file) {
      if (failure === 'allocate') throw new Error('allocation failed')
      allocations.push(file)
      return 'blob:synthetic'
    },
    revokeObjectURL(value) { revocations.push(value) },
  }
  const document = {
    createElement() {
      return {
        getContext: () => failure === 'canvas' ? null : { drawImage() {} },
        toBlob: callback => callback(new Blob(['small image'], { type: 'image/jpeg' })),
      }
    },
  }
  const exports = {}
  new Function('exports', 'URL', 'Image', 'document', outputText)(exports, url, Image, document)
  const file = new File([new Uint8Array(600 * 1024)], 'fixture.jpg', { type: 'image/jpeg', lastModified: 12 })
  return { compress: () => exports.compressImage(file), file, allocations, revocations }
}

for (const failure of [null, 'decode', 'canvas', 'allocate']) {
  test('image object URL lifetime: ' + (failure ?? 'success'), async () => {
    const f = fixture(failure)
    const result = await f.compress()
    if (failure) assert.equal(result, f.file)
    else {
      assert.ok(result.size < f.file.size)
      assert.equal(result.name, f.file.name)
      assert.equal(result.lastModified, f.file.lastModified)
    }
    assert.deepEqual(f.allocations, failure === 'allocate' ? [] : [f.file])
    assert.deepEqual(f.revocations, failure === 'allocate' ? [] : ['blob:synthetic'])
  })
}

const mediaSources={
 seller:readFileSync(new URL('../src/utils/chatMedia.ts',import.meta.url),'utf8'),
 buyer:readFileSync(new URL('../../../third_party/dujiao-next/user/src/utils/chatMedia.ts',import.meta.url),'utf8')
}
function mediaFixture(which,failure){
 const allocations=[],revocations=[],timers=new Map(),targets=[]
 let timerId=0,videoDisposed=false
 class Resource extends EventTarget{
  listeners=new Map()
  addEventListener(name,fn,opts){super.addEventListener(name,fn,opts);this.listeners.set(fn,name)}
  removeEventListener(name,fn,opts){super.removeEventListener(name,fn,opts);this.listeners.delete(fn)}
  removeAttribute(name){if(name==='src')videoDisposed=true}
 }
 class Image extends Resource{
  naturalWidth=1600
  naturalHeight=1200
  set src(value){
   if(failure==='decode-stall')return
   if(failure==='sync-load')this.dispatchEvent(new Event('load'))
   else queueMicrotask(()=>this.dispatchEvent(new Event(failure==='decode'?'error':'load')))
  }
  constructor(){super();targets.push(this)}
 }
 class Video extends Resource{
  videoWidth=640
  videoHeight=480
  duration=8
  readyState=2
  _current=0
  set src(value){queueMicrotask(()=>this.dispatchEvent(new Event('loadedmetadata')))}
  get currentTime(){return this._current}
  set currentTime(value){this._current=value;if(failure!=='seek-stall')queueMicrotask(()=>this.dispatchEvent(new Event('seeked')))}
  pause(){}
  load(){}
  constructor(){super();targets.push(this)}
 }
 const URL={createObjectURL(file){allocations.push(file);return 'blob:fixture'},revokeObjectURL(url){revocations.push(url)}}
 const document={createElement(tag){if(tag==='video')return new Video()
  return {width:0,height:0,getContext:()=>({drawImage(){}}),toBlob(callback){if(failure!=='encode-stall')queueMicrotask(()=>callback(new Blob(['sample'],{type:'image/jpeg'})))}}
 }}
 const {outputText:code}=ts.transpileModule(mediaSources[which],{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
 const exports={}
 new Function('exports','URL','Image','document','setTimeout','clearTimeout',code)(
  exports,URL,Image,document,(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id},id=>timers.delete(id))
 const photo=new File([new Uint8Array(600*1024)],'synthetic.jpg',{type:'image/jpeg',lastModified:12})
 const video=new File(['synthetic video'],'synthetic.mp4',{type:'video/mp4',lastModified:13})
 return {exports,photo,video,allocations,revocations,timers,targets,videoDisposed:()=>videoDisposed}
}

for(const which of ['seller','buyer']){
 test(which+' image decode failure cleans its local URL',async()=>{
  const f=mediaFixture(which,'decode')
  assert.equal(await f.exports.compressImage(f.photo),f.photo)
  assert.deepEqual(f.revocations,['blob:fixture'])
 })
 test(which+' abort during stalled image decode settles and revokes resources',async()=>{
  const f=mediaFixture(which,'decode-stall'),controller=new AbortController()
  const pending=f.exports.compressImage(f.photo,controller.signal).then(()=> 'resolved',e=>e.name)
  await Promise.resolve()
  controller.abort()
  assert.equal(await Promise.race([pending,new Promise(resolve=>setImmediate(()=>resolve('pending')))]),'AbortError')
  assert.deepEqual(f.revocations,['blob:fixture'])
  assert.equal(f.targets[0].listeners.size,0)
  assert.equal(f.timers.size,0)
 })
 test(which+' stalled seek and encoding have a bounded media preparation deadline',async()=>{
  for(const phase of ['seek-stall','encode-stall']){
   const f=mediaFixture(which,phase)
   const pending=f.exports.getVideoThumbnail(f.video).then(()=> 'resolved',e=>e.name)
   await new Promise(resolve=>setImmediate(resolve))
   const deadline=[...f.timers.values()].find(x=>x.ms>0&&x.ms<=20000)
   assert.ok(deadline,'media preparation deadline absent')
   deadline.fn()
   assert.equal(await pending,'TimeoutError')
   assert.equal(f.videoDisposed(),true)
   assert.deepEqual(f.revocations,['blob:fixture'])
   assert.ok(f.targets.every(x=>x.listeners.size===0))
  }
 })
 test(which+' image listeners are installed before an immediate load event',async()=>{
  const f=mediaFixture(which,'sync-load')
  const result=await Promise.race([f.exports.compressImage(f.photo),new Promise(resolve=>setImmediate(()=>resolve(null)))])
  assert.ok(result&&result.size<f.photo.size)
  assert.deepEqual(f.revocations,['blob:fixture'])
 })
}
