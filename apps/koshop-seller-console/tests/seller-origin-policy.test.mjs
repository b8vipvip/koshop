import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
const source=readFileSync(new URL('../server/server.mjs',import.meta.url),'utf8')
const start=source.indexOf('const secure=req'),end=source.indexOf('const setCookie=',start)
const allows=new Function(source.slice(start,end)+';return sellerMutationOriginAllowed')()
const request=(headers,method='POST')=>({headers,method,socket:{encrypted:false}})
test('seller mutation origin matches deployed public proxy scheme and host',()=>{
 const host={host:'seller.fixture.invalid','x-forwarded-proto':'https'}
 assert.equal(allows(request({...host,origin:'https://seller.fixture.invalid','sec-fetch-site':'same-origin'})),true)
 assert.equal(allows(request({...host,origin:'http://seller.fixture.invalid'})),false)
 assert.equal(allows(request({...host,origin:'https://sibling.fixture.invalid','sec-fetch-site':'same-site'})),false)
 assert.equal(allows(request({...host,'sec-fetch-site':'cross-site'})),false)
 assert.equal(allows(request({...host,origin:'null'})),false)
 assert.equal(allows(request({...host,origin:['https://seller.fixture.invalid']})),false)
 assert.equal(allows(request({...host})),true)
 assert.equal(allows(request({...host,origin:'https://sibling.fixture.invalid'},'GET')),true)
})
