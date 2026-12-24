import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
function fixture(){
  const source=readFileSync(new URL('../src/api/product.ts',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export const /gm,'const ')
  const calls=[]
  const api={get:async(path,opts)=>{calls.push({path,opts});return {data:{}}}}
  const routes=new Function('api',stripTypeScriptTypes(source)+'\nreturn {productAPI,postAPI}')(api)
  return {...routes,calls}
}
test('catalog and blog details escape a literal slug as one path segment',async()=>{
  const f=fixture(),slug='中文 #?%'
  await f.productAPI.detail(slug)
  await f.postAPI.detail(slug)
  assert.deepEqual(f.calls.map(x=>x.path),[
    '/public/products/'+encodeURIComponent(slug),
    '/public/posts/'+encodeURIComponent(slug),
  ])
})
test('invalid catalog path segments never dispatch or navigate to another API route',async()=>{
  const f=fixture()
  for(const slug of ['', '.', '..', '../orders', 'a/b', 'a\\b', 'a\u0000b', 'a\u007fb', 42, '\ud800']){
    await assert.rejects(async()=>f.productAPI.detail(slug))
    await assert.rejects(async()=>f.postAPI.detail(slug))
  }
  assert.deepEqual(f.calls,[])
  await f.productAPI.detail('simple-slug')
  assert.equal(f.calls[0].path,'/public/products/simple-slug')
})
