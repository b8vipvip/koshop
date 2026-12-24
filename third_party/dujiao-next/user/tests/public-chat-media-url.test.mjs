import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {safePublicChatMediaURL} from '../src/utils/publicChatMediaURL.mjs'
test('buyer history media URLs permit only safe normal relative or HTTP(S) values',()=>{
 for(const url of ['/uploads/a.png','https://cdn.invalid/a%20b.png','http://localhost:8080/a'])assert.equal(safePublicChatMediaURL(url),url)
 for(const url of ['',null,{},'javascript:fixture','//external.invalid/a','/\\external.invalid/a','https://fixture:fixture@external.invalid/a','data:image/png;base64,fixture','https:external.invalid/a']) assert.equal(safePublicChatMediaURL(url),'')
})
test('actual overlay media bindings use validated inert URLs',()=>{
 const src=readFileSync(new URL('../src/components/CustomerChatOverlay.vue',import.meta.url),'utf8')
 const template=src.slice(0,src.indexOf('<script setup'))
 assert.doesNotMatch(template,/:(?:href|src|poster)="message\./)
 assert.match(template,/地址不可用/)
 assert.match(template,/rel="noopener noreferrer"/)
})
test('unsafe media URL cannot confirm an otherwise matching committed send',()=>{
 const src=readFileSync(new URL('../src/components/CustomerChatOverlay.vue',import.meta.url),'utf8')
 const start=src.indexOf('function isCommittedBuyerMessage('),end=src.indexOf('const request =',start)
 const acknowledge=new Function('safePublicChatMediaURL',stripTypeScriptTypes(src.slice(start,end))+';return isCommittedBuyerMessage')(safePublicChatMediaURL)
 const fixture={id:9,sender:'buyer',type:'image',content:'fixture',url:'/uploads/fixture.png',fileName:'fixture.png',size:3}
 assert.equal(acknowledge(fixture,'media',{type:'image',fileName:'fixture.png',size:3}),true)
 assert.equal(acknowledge({...fixture,url:'javascript:fixture'},'media',{type:'image',fileName:'fixture.png',size:3}),false)
})
