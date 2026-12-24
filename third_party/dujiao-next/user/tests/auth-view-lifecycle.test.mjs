import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, reactive, ref, watch } from 'vue'
import { safeAuthRedirect, safeAuthorizationUrl } from '../src/utils/authNavigation.mjs'
import { rememberTelegramOidcIntent, consumeTelegramOidcIntent } from '../src/utils/telegramOidcIntent.mjs'

function deferred(){let resolve;const promise=new Promise(yes=>{resolve=yes});return {promise,resolve}}
function loginFixture(opts={}){
 const s=readFileSync(new URL('../src/views/auth/Login.vue',import.meta.url),'utf8')
 const start=s.indexOf(s.includes('let telegramCallbackName:')?'let telegramCallbackName:':'const telegramCallbackName =')
 const code=s.slice(start,s.indexOf('</script>'))
 const calls={scripts:[],session:[],routes:[],credentials:[],clears:0,intervals:0}
 let mount,unmount
 const userAuthStore=reactive({token:'',loading:false,challengeToken:'',challengeExpiresAt:'',
   login:async payload=>{calls.credentials.push(payload);return {requiresTotp:false}},
   telegramLogin:async payload=>{calls.credentials.push(payload);return {requiresTotp:false}},
   clearChallenge:()=>{calls.clears++;userAuthStore.challengeToken=''},...opts.store})
 const win={location:{href:''}}
 const widget={innerHTML:'',appendChild:s=>calls.scripts.push(s)}
 const args={ref,computed,reactive,watch,onMounted:fn=>{mount=fn},onUnmounted:fn=>{unmount=fn},onBeforeUnmount:fn=>{unmount=fn},
  userAuthStore,userAuthAPI:{telegramOidcStart:async()=>({data:{data:{auth_url:'https://fixture.invalid/authorize?state=synthetic'}}}),...opts.api},
  appStore:{loadConfig:opts.loadConfig|| (async()=>{})},localStorage:{getItem:()=>null},sessionStorage:{setItem:(...x)=>calls.session.push(x),removeItem:k=>calls.session.push([k])},
  window:win,document:{createElement:()=>({attrs:{},setAttribute(k,v){this.attrs[k]=v}})},router:{push:async x=>calls.routes.push(x),replace:async x=>calls.routes.push(x)},
  route:{query:{},path:'/auth/login'},safeAuthRedirect,safeAuthorizationUrl,rememberTelegramOidcIntent,debounceAsync:fn=>Object.assign(fn,{cancel(){}}),
  email:ref('synthetic@example.invalid'),password:ref('synthetic'),rememberMe:ref(false),error:ref(''),info:ref(''),step:ref('password'),totpMode:ref('code'),
  totpCode:ref(''),recoveryCode:ref(''),challengeRemainingSeconds:ref(0),challengeTimer:null,formValidation:{validateAll:()=>true},
  captchaPayload:ref({}),turnstileToken:ref(''),imageCaptchaRef:ref(null),turnstileRef:ref(null),captchaProvider:ref('none'),loginCaptchaEnabled:ref(false),
  telegramWidgetRef:ref(widget),telegramLoginMode:ref('widget'),telegramBotUsername:ref('synthetic'),showTelegramWidget:ref(true),isTelegramMiniApp:ref(false),
  miniAppInitData:ref(''),telegramMiniAppEntryLink:ref(''),openTelegramCompatibleLink(){},t:key=>key,setInterval:()=>{calls.intervals++;return 1},clearInterval(){}}
 const f=new Function(...Object.keys(args),stripTypeScriptTypes(code)+'\nreturn {performLogin,startTelegramOidc,renderTelegramWidget,enter2FAStep,error,step}')(...Object.values(args))
 return {...f,calls,userAuthStore,window:win,mount:()=>mount(),unmount:()=>unmount()}
}
function callbackFixture(intent, opts={}){
 const s=readFileSync(new URL('../src/views/auth/TelegramCallback.vue',import.meta.url),'utf8')
 const text=s.slice(s.indexOf('const loading ='),s.indexOf('</script>'))
 let mount,unmount=()=>{}
 const calls={routes:[],clears:0,bind:0,login:0}
 const store=reactive({token:intent==='bind'?'a':'',user:intent==='bind'?{id:1}:null,challengeToken:'',clearChallenge:()=>{calls.clears++},telegramOidcLogin:async()=>{calls.login++;return {requiresTotp:false}},...opts.store})
 const state='A'.repeat(43)
 const entries=new Map()
 const sessionStorage={getItem:k=>entries.get(k)||null,setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k)}
 if(!opts.noRecord)rememberTelegramOidcIntent(sessionStorage,'https://oauth.telegram.org/auth?state='+state,intent,intent==='bind'?'1':'',opts.redirect||'')
 if(opts.legacyBind)sessionStorage.setItem('tg_oidc_intent','bind')
 const args={ref,onMounted:fn=>{mount=fn},onBeforeUnmount:fn=>{unmount=fn},userAuthStore:store,
  userProfileAPI:{telegramOidcBindCallback:async()=>{calls.bind++},...opts.api},
  localStorage:{getItem:()=>store.token||null},sessionStorage,
  route:reactive({query:{code:'synthetic-code',state:opts.mismatch?'B'.repeat(43):state}}),router:{replace:async x=>calls.routes.push(x)},t:key=>key,safeAuthRedirect,consumeTelegramOidcIntent}
 const f=new Function(...Object.keys(args),stripTypeScriptTypes(text)+'\nreturn {loading,errMsg}')(...Object.values(args))
 return {...f,store,calls,mount:()=>mount(),unmount:()=>unmount(),route:args.route}
}
test('retired login widget callback cannot dispatch or report errors',async()=>{
 const f=loginFixture();await f.mount()
 const old=f.calls.scripts[0],name=old.attrs['data-onauth'].split('(')[0],callback=f.window[name]
 f.renderTelegramWidget()
 assert.notEqual(f.calls.scripts[1].attrs['data-onauth'].split('(')[0],name)
 callback({id:1,auth_date:1,hash:'synthetic'});old.onerror();await Promise.resolve()
 assert.equal(f.calls.credentials.length,0);assert.equal(f.error.value,'')
 f.unmount()
})
test('unmounted login initialization cannot recreate widget',async()=>{
 const pending=deferred();const f=loginFixture({loadConfig:()=>pending.promise})
 const old=f.mount();f.unmount();pending.resolve();await old
 assert.equal(f.calls.scripts.length,0)
})
test('delayed OIDC start retired with login view cannot modify session or navigate',async()=>{
 const pending=deferred();const f=loginFixture({api:{telegramOidcStart:()=>pending.promise}})
 await f.mount();const old=f.startTelegramOidc();f.unmount()
 pending.resolve({data:{data:{auth_url:'https://fixture.invalid/authorize'}}});await old
 assert.deepEqual(f.calls.session,[]);assert.equal(f.window.location.href,'')
})
test('unmount aborts view-owned credential intent and ignores late receipt',async()=>{
 const pending=deferred();const f=loginFixture({store:{login:()=>pending.promise}})
 await f.mount();const old=f.performLogin();f.unmount();pending.resolve({requiresTotp:false});await old
 assert.equal(f.calls.clears,1);assert.deepEqual(f.calls.routes,[])
})
test('expired challenge does not leave a countdown timer running',async()=>{
 const f=loginFixture();await f.mount()
 f.userAuthStore.challengeToken='synthetic';f.userAuthStore.challengeExpiresAt=new Date(Date.now()-2000).toISOString()
 f.enter2FAStep();assert.equal(f.step.value,'password');assert.equal(f.calls.intervals,0)
 f.unmount()
})
test('binding callback cannot navigate replacement account after a late response',async()=>{
 const pending=deferred();const f=callbackFixture('bind',{api:{telegramOidcBindCallback:()=>pending.promise}})
 const old=f.mount();f.store.token='b';pending.resolve();await old
 assert.deepEqual(f.calls.routes,[])
})
test('retired login callback invalidates intent and skips late navigation',async()=>{
 const pending=deferred();const f=callbackFixture('login',{store:{telegramOidcLogin:()=>pending.promise}})
 const old=f.mount();f.unmount();f.store.token='a';pending.resolve({requiresTotp:false});await old
 assert.equal(f.calls.clears,1);assert.deepEqual(f.calls.routes,[])
})
test('valid TOTP handoff preserves challenge and restricts return destination',async()=>{
 const f=callbackFixture('login',{redirect:'//fixture.invalid',store:{telegramOidcLogin:async()=>{f.store.challengeToken='synthetic';return {requiresTotp:true}}}})
 await f.mount();f.unmount()
 assert.deepEqual(f.calls.routes,[{path:'/auth/login',query:{tg2fa:'1'}}]);assert.equal(f.calls.clears,0)
})
test('navigation accepts internal application paths and HTTPS provider URLs only',()=>{
 assert.equal(safeAuthRedirect('/me/orders?x=%2f'),'/me/orders?x=%2f')
 for(const bad of ['//fixture.invalid','/\\fixture.invalid','/%2Ffixture.invalid','/%5Cfixture.invalid','https://fixture.invalid','/a\n'])assert.equal(safeAuthRedirect(bad),'/me/orders')
 assert.equal(safeAuthorizationUrl('https://fixture.invalid/?state=x'),'https://fixture.invalid/?state=x')
 for(const bad of ['http://fixture.invalid','https://user@fixture.invalid','javascript:alert(1)','//fixture.invalid'])assert.equal(safeAuthorizationUrl(bad),'')
})

test('callback without matching browser state never dispatches an auth or bind request',async()=>{
 for(const intent of ['login','bind']){
  for(const opts of [{noRecord:true},{mismatch:true}]){
   const f=callbackFixture(intent,opts);await f.mount()
   assert.equal(f.calls.login,0);assert.equal(f.calls.bind,0);assert.equal(f.loading.value,false)
  }
 }
})
test('bind callback from different browser account never dispatches',async()=>{
 const f=callbackFixture('bind',{legacyBind:true});f.store.user={id:2};await f.mount()
 assert.equal(f.calls.bind,0);assert.equal(f.loading.value,false)
})

test('current OIDC login start records matching browser state before navigating',async()=>{
 const state='D'.repeat(43)
 const f=loginFixture({api:{telegramOidcStart:async()=>({data:{data:{auth_url:'https://oauth.telegram.org/auth?state='+state}}})}})
 await f.mount();await f.startTelegramOidc()
 assert.equal(f.window.location.href,'https://oauth.telegram.org/auth?state='+state)
 const entry=f.calls.session.find(x=>x[0]==='tg_oidc_v2_intent')
 const record=JSON.parse(entry[1]);assert.equal(record.state,state);assert.equal(record.kind,'login')
 f.unmount()
})
