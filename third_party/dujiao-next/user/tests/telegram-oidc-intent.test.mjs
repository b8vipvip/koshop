import assert from 'node:assert/strict'
import test from 'node:test'
import { rememberTelegramOidcIntent, consumeTelegramOidcIntent } from '../src/utils/telegramOidcIntent.mjs'
const state = 'A'.repeat(43), other = 'B'.repeat(43), endpoint = 'https://oauth.telegram.org/auth?state='
function storage(){
 const records=new Map()
 return {getItem:k=>records.get(k)||null,setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k),records}
}
test('same-browser login state is consumed once and mismatching callback leaves active state intact',()=>{
 const s=storage()
 assert.equal(rememberTelegramOidcIntent(s,endpoint+state,'login','','/me/orders',1000),endpoint+state)
 assert.equal(consumeTelegramOidcIntent(s,other,'',1001),null)
 assert.deepEqual(consumeTelegramOidcIntent(s,state,'',1002),{kind:'login',redirect:'/me/orders'})
 assert.equal(consumeTelegramOidcIntent(s,state,'',1003),null)
})
test('bind state is bound to original account, login record cannot bind and legacy marker fails closed',()=>{
 const s=storage()
 rememberTelegramOidcIntent(s,endpoint+state,'bind','123','',1000)
 assert.equal(consumeTelegramOidcIntent(s,state,'456',1001),null)
 assert.equal(consumeTelegramOidcIntent(s,state,'123',1002),null)
 rememberTelegramOidcIntent(s,endpoint+state,'bind','123','',1000)
 assert.deepEqual(consumeTelegramOidcIntent(s,state,'123',1001),{kind:'bind',redirect:''})
 rememberTelegramOidcIntent(s,endpoint+state,'login','','',1000)
 assert.equal(consumeTelegramOidcIntent(s,state,'123',1001),null)
 s.setItem('tg_oidc_intent','bind')
 assert.equal(consumeTelegramOidcIntent(s,state,'123',1001),null)
})
test('expired and rollback timestamps fail closed; replacing a flow retires old state',()=>{
 const s=storage()
 rememberTelegramOidcIntent(s,endpoint+state,'login','','',1000)
 assert.equal(consumeTelegramOidcIntent(s,state,'',601000),null)
 rememberTelegramOidcIntent(s,endpoint+state,'login','','',1000)
 assert.equal(consumeTelegramOidcIntent(s,state,'',999),null)
 rememberTelegramOidcIntent(s,endpoint+state,'login','','',1000)
 rememberTelegramOidcIntent(s,endpoint+other,'login','','',1001)
 assert.equal(consumeTelegramOidcIntent(s,state,'',1002),null)
 assert.deepEqual(consumeTelegramOidcIntent(s,other,'',1003),{kind:'login',redirect:''})
})
test('unexpected endpoint, malformed/duplicate state, storage failure and external return target rejected',()=>{
 const s=storage()
 for(const url of ['https://fixture.invalid/auth?state='+state,endpoint+'short',endpoint+state+'&state='+other,'http://oauth.telegram.org/auth?state='+state])
   assert.equal(rememberTelegramOidcIntent(s,url,'login','','',1000),'')
 assert.equal(rememberTelegramOidcIntent(s,endpoint+state,'bind','0','',1000),'')
 assert.equal(rememberTelegramOidcIntent({...s,setItem(){throw Error('synthetic storage failure')}},endpoint+state,'login','','',1000),'')
 rememberTelegramOidcIntent(s,endpoint+state,'login','','//fixture.invalid',1000)
 assert.deepEqual(consumeTelegramOidcIntent(s,state,'',1001),{kind:'login',redirect:''})
})
