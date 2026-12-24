import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { ref, reactive, computed, watch } from 'vue'
import { rememberTelegramOidcIntent } from '../src/utils/telegramOidcIntent.mjs'

function deferred() {
  let resolve
  const promise = new Promise(yes => { resolve = yes })
  return { promise, resolve }
}
function fixture(overrides = {}) {
  const s = readFileSync(new URL('../src/views/personal/SecurityPanel.vue', import.meta.url), 'utf8')
  const code = s.slice(s.indexOf('const securityForm ='), s.indexOf('const formatDate'))
  const calls = { logouts: [], session: [], binds: [], scripts: [] }
  const auth = reactive({ token: 'fixture-a', user: {id:1}, logout: path => calls.logouts.push(path) })
  const userProfileStore = {
    profile: {}, telegramBinding: { bound: false }, securityError: '',
    sendChangeEmailCode: async () => true, changeEmail: async () => true, changePassword: async () => true,
    bindTelegram: async payload => { calls.binds.push(payload); return true },
    bindTelegramMiniApp: async () => true, unbindTelegram: async () => true,
    ...overrides.store,
  }
  const window = { location: { href: '' }, setInterval: () => 1, clearInterval() {} }
  const widget = { innerHTML: '', appendChild: script => calls.scripts.push(script) }
  const document = { createElement: () => ({ attrs: {}, setAttribute(k,v){ this.attrs[k]=v } }) }
  const args = { ref, reactive, computed, watch, userAuthStore: auth, userProfileStore,
    appStore: { config: { telegram_auth: { enabled:true, bot_username:'fixture', mode:'widget' } } },
    telegramMiniAppStore: { isMiniApp:false, isReady:false },
    buildTelegramMiniAppEntryLink: () => '', openTelegramCompatibleLink() {}, t:key=>key,
    window, document, localStorage:{ getItem:()=>auth.token },
    userProfileAPI:{ telegramOidcBindStart: async () => ({ data:{ data:{ auth_url:'https://fixture.invalid' } } }), ...overrides.api },
    sessionStorage:{ setItem:(...a)=>calls.session.push(a), removeItem(){} }, rememberTelegramOidcIntent }
  const f = new Function(...Object.keys(args), stripTypeScriptTypes(code) + '\nreturn {securityForm,passwordForm,securityAlert,oldCodeCooldown,newCodeCooldown,handleSendNewCode,handleChangeEmail,handleChangePassword,startTelegramOidcBind,renderTelegramWidget,telegramSectionRef,invalidate:typeof invalidateSecurityView==="function"?invalidateSecurityView:()=>{},mount:()=>{if(typeof viewMounted !=="undefined")viewMounted=true;else window[telegramCallbackName]=handleTelegramBind}}')(...Object.values(args))
  f.telegramSectionRef.value = { telegramWidgetRef:widget }
  f.mount()
  return {...f,window,calls,switchAccount:()=>{auth.token='fixture-b';f.invalidate()}}
}
test('old password change receipt cannot log out replacement account', async () => {
  const pending=deferred()
  const f=fixture({store:{changePassword:()=>pending.promise}})
  Object.assign(f.passwordForm,{oldPassword:'synthetic-old',newPassword:'synthetic-new',confirmPassword:'synthetic-new'})
  const old=f.handleChangePassword()
  f.switchAccount()
  pending.resolve(true)
  await old
  assert.deepEqual(f.calls.logouts,[])
  assert.equal(f.securityAlert.value,null)
})
test('old code response for replaced email keeps rate limit but cannot show old success',async()=>{
  const pending=deferred()
  const f=fixture({store:{sendChangeEmailCode:()=>pending.promise}})
  f.securityForm.newEmail='old@example.invalid'
  const old=f.handleSendNewCode()
  f.securityForm.newEmail='new@example.invalid'
  pending.resolve(true)
  await old
  assert.equal(f.newCodeCooldown.value,60)
  assert.equal(f.securityAlert.value,null)
})
test('old OIDC start cannot write intent or navigate after account change',async()=>{
  const pending=deferred()
  const f=fixture({api:{telegramOidcBindStart:()=>pending.promise}})
  const old=f.startTelegramOidcBind()
  f.switchAccount()
  pending.resolve({data:{data:{auth_url:'https://fixture.invalid'}}})
  await old
  assert.deepEqual(f.calls.session,[])
  assert.equal(f.window.location.href,'')
})
test('replaced widget callback and script error are retired before new account widget',async()=>{
  const f=fixture()
  f.renderTelegramWidget()
  const oldScript=f.calls.scripts[0]
  const name=oldScript.attrs['data-onauth'].split('(')[0]
  const oldCallback=f.window[name]
  f.switchAccount()
  f.renderTelegramWidget()
  const newName=f.calls.scripts[1].attrs['data-onauth'].split('(')[0]
  assert.notEqual(newName,name)
  assert.equal(f.window[name],undefined)
  oldCallback({id:1,auth_date:1,hash:'synthetic'})
  oldScript.onerror()
  await Promise.resolve()
  assert.deepEqual(f.calls.binds,[])
  assert.equal(f.securityAlert.value,null)
})
test('current password change still requests logout',async()=>{
  const f=fixture()
  Object.assign(f.passwordForm,{oldPassword:'synthetic-old',newPassword:'synthetic-new',confirmPassword:'synthetic-new'})
  await f.handleChangePassword()
  assert.deepEqual(f.calls.logouts,['/auth/login?reason=password_changed'])
})

test('current bind start records state and specific buyer before navigation',async()=>{
 const state='C'.repeat(43)
 const f=fixture({api:{telegramOidcBindStart:async()=>({data:{data:{auth_url:'https://oauth.telegram.org/auth?state='+state}}})}})
 await f.startTelegramOidcBind()
 assert.equal(f.window.location.href,'https://oauth.telegram.org/auth?state='+state)
 assert.equal(f.calls.session.length,1)
 const record=JSON.parse(f.calls.session[0][1])
 assert.equal(record.kind,'bind');assert.equal(record.account,'1');assert.equal(record.state,state)
})
