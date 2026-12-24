import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { ref, reactive, watch, nextTick } from 'vue'
function deferred(){let resolve;const promise=new Promise(yes=>{resolve=yes});return {promise,resolve}}
function fixture(save){
 const s=readFileSync(new URL('../src/views/personal/ProfilePanel.vue',import.meta.url),'utf8')
 const code=s.slice(s.indexOf('const profileForm ='),s.indexOf('</script>'))
 const userAuthStore=reactive({token:'a'})
 const userProfileStore=reactive({profile:{nickname:'first',locale:'zh-CN'},savingProfile:false,saveProfile:async payload=>save(payload,userProfileStore)})
 const args={ref,reactive,watch,userAuthStore,userProfileStore,localStorage:{getItem:()=>userAuthStore.token},onUnmounted:()=>{},t:key=>key}
 const f=new Function(...Object.keys(args),stripTypeScriptTypes(code)+'\nreturn {profileForm,profileAlert,handleSaveProfile}')(...Object.values(args))
 return {...f,userProfileStore,switchAccount:()=>{userAuthStore.token='b';userProfileStore.profile=null}}
}
test('account switch clears old profile form and old save result cannot alert new account',async()=>{
 const pending=deferred()
 const f=fixture(()=>pending.promise)
 f.profileForm.nickname='old draft'
 const old=f.handleSaveProfile()
 f.switchAccount()
 await nextTick()
 assert.equal(f.profileForm.nickname,'')
 f.userProfileStore.profile={nickname:'new',locale:'en-US'}
 await nextTick()
 pending.resolve(true)
 await old
 assert.equal(f.profileForm.nickname,'new')
 assert.equal(f.profileAlert.value,null)
})
test('delayed profile receipt cannot overwrite edited and restored draft; duplicate save locked',async()=>{
 const pending=deferred()
 let calls=0
 const f=fixture(async(payload,store)=>{calls++;await pending.promise;store.profile={nickname:'canonical',locale:payload.locale};return true})
 f.profileForm.nickname='draft'
 const old=f.handleSaveProfile()
 const duplicate=f.handleSaveProfile()
 f.profileForm.nickname='different';f.profileForm.nickname='draft'
 pending.resolve()
 await Promise.all([old,duplicate])
 await nextTick()
 assert.equal(calls,1)
 assert.equal(f.profileForm.nickname,'draft')
})
test('unchanged current form receives normalized profile receipt',async()=>{
 const f=fixture(async(payload,store)=>{store.profile={nickname:'canonical',locale:payload.locale};return true})
 f.profileForm.nickname='draft'
 await f.handleSaveProfile()
 await nextTick()
 assert.equal(f.profileForm.nickname,'canonical')
})
