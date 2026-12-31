import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {safeSellerChatURL,safeSellerDetailPath} from '../src/utils/chat-display-url.mjs'
test('safe media URL policy rejects invalid historic values and preserves normal media',()=>{
 for(const value of ['/uploads/a.png','https://cdn.invalid/a%20b.png','http://localhost:8080/a'])assert.equal(safeSellerChatURL(value),value)
 for(const value of [undefined,null,[], 'javascript:fixture','//external.invalid/a','/\\external.invalid/a','https://fixture:fixture@external.invalid/a','https://cdn.invalid/\na','data:image/png;base64,fixture','uploads/a','https:external.invalid/a'])assert.equal(safeSellerChatURL(value),'')
})
test('seller detail path uses a single exact route segment',()=>{
 assert.equal(safeSellerDetailPath('products',42),'/products/42')
 assert.equal(safeSellerDetailPath('orders','9007199254740993'),'/orders/9007199254740993')
 assert.equal(safeSellerDetailPath('orders','KS+001'),'/orders/KS%2B001')
 for(const id of [undefined,{},0,-1,'','../orders','..','a/b','a\\b'])assert.equal(safeSellerDetailPath('products',id),'')
})
test('actual message bubble sends URL fields through safe computed bindings',()=>{
 const src=readFileSync(new URL('../src/components/MessageBubble.vue',import.meta.url),'utf8')
 // Inspect full template (the component has a nested <template> for plain text).
 assert.doesNotMatch(src.split('<script setup')[0],/:(?:href|src|poster)="item\./)
 assert.match(src,/rel="noopener noreferrer"/)
 assert.match(src,/地址不可用/)
 const script=src.split('<script setup lang="ts">')[1].split('</script>')[0].replace(/import[^;]+;/g,'')
 const fixture={sender:'buyer',senderAvatar:'javascript:fixture',url:'//external.invalid/media',thumbnailUrl:'/uploads/thumb.png',card:{cover:'/\\external.invalid/cover',productId:'../orders',orderId:'42'}}
 const result=new Function('computed','defineProps','safeSellerChatURL','safeSellerDetailPath',stripTypeScriptTypes(script)+';return {avatar,mediaUrl,mediaThumb,productCover,productHref,orderHref}')(
    getter=>getter,()=>({item:fixture}),safeSellerChatURL,safeSellerDetailPath)
 assert.deepEqual(Object.fromEntries(Object.entries(result).map(([k,get])=>[k,get()])),{avatar:'',mediaUrl:'',mediaThumb:'/uploads/thumb.png',productCover:'',productHref:'',orderHref:'/orders/42'})
})

test('message bubble exposes image preview, native video controls and safe file download links',()=>{
 const src=readFileSync(new URL('../src/components/MessageBubble.vue',import.meta.url),'utf8')
 const template=src.split('<script setup')[0]
 assert.match(template,/v-if="item\.type==='image' && mediaUrl"[\\s\\S]*?<img :src="mediaThumb\|\|mediaUrl"/)
 assert.match(template,/v-else-if="item\.type==='video' && mediaUrl"[\\s\\S]*?<video :src="mediaUrl" :poster="mediaThumb\|\|undefined" controls preload="metadata"/)
 assert.match(template,/v-else-if="item\.type==='file' && mediaUrl"[\\s\\S]*?target="_blank" rel="noopener noreferrer"/)
 assert.match(template,/v-else-if="\['image','video','file'\]\.includes\(item\.type\)"[\\s\\S]*?地址不可用/)
})
test('media computed bindings preserve valid originals and optional thumbnails',()=>{
 const src=readFileSync(new URL('../src/components/MessageBubble.vue',import.meta.url),'utf8')
 const script=src.split('<script setup lang="ts">')[1].split('</script>')[0].replace(/import[^;]+;/g,'')
 const computedBindings=(item)=>new Function('computed','defineProps','safeSellerChatURL','safeSellerDetailPath',script+';return {mediaUrl,mediaThumb}')(
   getter=>getter,()=>({item}),safeSellerChatURL,safeSellerDetailPath)
 const image=computedBindings({type:'image',url:'/uploads/original.png',thumbnailUrl:'/uploads/thumb.jpg'})
 assert.equal(image.mediaUrl(),'/uploads/original.png')
 assert.equal(image.mediaThumb(),'/uploads/thumb.jpg')
 const video=computedBindings({type:'video',url:'https://cdn.invalid/clip.webm',thumbnailUrl:''})
 assert.equal(video.mediaUrl(),'https://cdn.invalid/clip.webm')
 assert.equal(video.mediaThumb(),'')
 const invalid=computedBindings({type:'video',url:'javascript:alert(1)',thumbnailUrl:'//invalid/thumb.jpg'})
 assert.equal(invalid.mediaUrl(),'')
 assert.equal(invalid.mediaThumb(),'')
})
