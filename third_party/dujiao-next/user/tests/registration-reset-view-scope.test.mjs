import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { computed, reactive, ref, watch } from 'vue'
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
function fixture(register,opts={}){
 const file=register?'Register.vue':'Forgot.vue'
 const s=readFileSync(new URL('../src/views/auth/'+file,import.meta.url),'utf8')
 const code=s.slice(s.indexOf("const email = ref"),s.indexOf('</script>'))
 const calls={sends:0,submits:0,timers:0,clears:0,routes:[],invalidations:0}
 let mount,unmount=()=>{}
 const userAuthStore=reactive({token:'',loading:false,sendVerifyCode:async()=>{calls.sends++},register:async()=>{calls.submits++},forgotPassword:async()=>{calls.submits++},clearChallenge:()=>{calls.invalidations++},...opts.store})
 const args={ref,watch,computed,reactive,onMounted:fn=>{mount=fn},onBeforeUnmount:fn=>{unmount=fn},userAuthStore,
  appStore:{config:{email_verification_enabled:true,captcha:{provider:'none'}},loadConfig:opts.loadConfig||(async()=>{})},
  emailVerificationEnabled:ref(true),localStorage:{getItem:()=>null},router:{push:x=>calls.routes.push(x)},t:key=>key,
  getPasswordStrength:()=>0,useFormValidation:()=>({addRule(){},requiredRule(){},emailRule(){},minLengthRule(){},hasError:()=>false,touchField(){},validateAll:()=>true}),
  window:{setInterval:()=>++calls.timers,clearInterval:()=>{calls.clears++}},clearInterval:()=>{calls.clears++},debounceAsync:fn=>Object.assign(fn,{cancel(){}})}
 if(register){delete args.emailVerificationEnabled}
 const f=new Function(...Object.keys(args),stripTypeScriptTypes(code)+'\nreturn {email,code,error,countdown,captchaPayload,turnstileToken,performSendCode,handleCaptchaConfigStale,submit:typeof performRegister==="function"?performRegister:performReset,password:typeof password==="undefined"?newPassword:password,agreed:typeof agreed==="undefined"?null:agreed}')(...Object.values(args))
 f.email.value='synthetic@example.invalid';f.password.value='synthetic';f.code.value='synthetic';if(f.agreed)f.agreed.value=true
 return {...f,calls,mount:()=>mount(),unmount:()=>unmount()}
}
for(const register of [true,false]){
 const label=register?'registration':'reset'
 test(label+': send code finishing after view retirement cannot start timer',async()=>{
  const pending=deferred();const f=fixture(register,{store:{sendVerifyCode:()=>pending.promise}})
  await f.mount();const old=f.performSendCode();f.unmount();pending.resolve();await old
  assert.equal(f.calls.timers,0)
 })
 test(label+': duplicate pending send locked; existing rate limit remains',async()=>{
  const pending=deferred();let calls=0
  const f=fixture(register,{store:{sendVerifyCode:()=>{calls++;return pending.promise}}})
  await f.mount();const old=f.performSendCode();const duplicate=f.performSendCode()
  pending.resolve();await Promise.all([old,duplicate])
  assert.equal(calls,1);assert.equal(f.countdown.value,60);assert.equal(f.calls.timers,1)
  f.unmount();assert.equal(f.calls.clears,1)
 })
 test(label+': old email send error cannot overwrite replacement challenge',async()=>{
  const pending=deferred()
  const f=fixture(register,{store:{sendVerifyCode:()=>pending.promise},loadConfig:async()=>{}})
  await f.mount();const old=f.performSendCode()
  f.email.value='replacement@example.invalid';f.captchaPayload.value={captcha_id:'synthetic-new'}
  pending.reject(new Error('old error'));await old
  assert.equal(f.error.value,'');assert.equal(f.captchaPayload.value.captcha_id,'synthetic-new')
  assert.equal(f.code.value,'')
  f.unmount()
 })
 test(label+': delayed config receipt does not clear replacement challenge',async()=>{
  const pending=deferred();let calls=0
  const f=fixture(register,{loadConfig:()=>++calls===1?Promise.resolve():pending.promise})
  await f.mount();const old=f.handleCaptchaConfigStale()
  f.captchaPayload.value={captcha_id:'synthetic-new'}
  pending.resolve();await old
  assert.equal(f.captchaPayload.value.captcha_id,'synthetic-new')
  f.unmount()
 })
 test(label+': detached mutation receipt cannot navigate replacement view',async()=>{
  const pending=deferred();const f=fixture(register,{store:{[register?'register':'forgotPassword']:()=>pending.promise}})
  await f.mount();const old=f.submit();f.unmount();pending.resolve();await old
  assert.deepEqual(f.calls.routes,[])
  if(register)assert.equal(f.calls.invalidations,1)
 })
 test(label+': valid current submit still navigates',async()=>{
  const f=fixture(register);await f.mount();await f.submit()
  assert.deepEqual(f.calls.routes,[register?'/me/orders':'/auth/login'])
  f.unmount()
 })
}
