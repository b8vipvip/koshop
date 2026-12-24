import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {ref,watch,reactive,effectScope} from 'vue'
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const response=data=>({data:{data}})
function fixture(overrides={},qr=async url=>'qr:'+url){
  const auth=reactive({token:'fixture-a'})
  const map=new Map([['user_token','fixture-a']])
  const storage={setItem:(key,value)=>map.set(key,String(value)),getItem:key=>map.get(key)??null}
  const api={status:async()=>response({enabled:false}),setup:async()=>response({secret:'fixture-secret',otpauth_url:'fixture-uri'}),
    enable:async()=>response({token:'fixture-rotated',recovery_codes:['fixture-recovery']}),
    disable:async()=>response({}),regenerateRecoveryCodes:async()=>response({recovery_codes:['fixture-regenerated']}),...overrides}
  const source=readFileSync(new URL('../src/components/security/TwoFactorSection.vue',import.meta.url),'utf8').split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm,'')
  const scope=effectScope()
  let mount,unmount
  const view=scope.run(()=>new Function('ref','watch','onMounted','onBeforeUnmount','useI18n','QRCode','userTotpAPI','useUserAuthStore','localStorage','pageAlertClass',
    stripTypeScriptTypes(source)+'\nreturn {status,setupResult,qrcodeDataUrl,enableCode,recoveryCodes,copied,loading,alert,mode,disableCode,regenerateCode,refreshStatus,startSetup,cancelSetup,submitEnable,submitDisable,submitRegenerate,openRegenerate,openDisable,acknowledgeRecoveryCodes}')(
    ref,watch,fn=>{mount=fn},fn=>{unmount=fn},()=>({t:key=>key}),{toDataURL:qr},api,()=>auth,storage,()=>'' ))
  function switchAccount(token='fixture-b'){storage.setItem('user_token',token);auth.token=token}
  return {view,auth,storage,switchAccount,mount:()=>mount?.(),dispose:()=>{unmount?.();scope.stop()}}
}

test('account switch clears displayed 2FA secrets and old pending status/QR cannot publish',async()=>{
  const qr=deferred(),qrStarted=deferred(),oldStatus=deferred()
  let count=0
  const f=fixture({status:()=> (++count===1?oldStatus.promise:Promise.resolve(response({enabled:true,recovery_codes_remaining:2})))},
     ()=>{qrStarted.resolve();return qr.promise}),v=f.view
  try{
    const pendingStatus=v.refreshStatus()
    const setup=v.startSetup()
    await qrStarted.promise
    f.switchAccount()
    assert.equal(v.setupResult.value,null)
    assert.equal(v.qrcodeDataUrl.value,'')
    assert.equal(v.status.value,null)
    qr.resolve('old-qr')
    oldStatus.resolve(response({enabled:false}))
    await Promise.all([pendingStatus,setup])
    assert.equal(v.setupResult.value,null)
    assert.equal(v.qrcodeDataUrl.value,'')
    assert.notEqual(v.status.value?.enabled,false)
  }finally{f.dispose()}
})

test('late A enable completion cannot rotate B token or expose A recovery codes',async()=>{
  const enable=deferred()
  const f=fixture({enable:()=>enable.promise}),v=f.view
  try{
    v.enableCode.value='fixture'
    const running=v.submitEnable()
    f.switchAccount()
    enable.resolve(response({token:'old-rotated',recovery_codes:['old-recovery']}))
    await running
    assert.equal(f.auth.token,'fixture-b')
    assert.equal(f.storage.getItem('user_token'),'fixture-b')
    assert.deepEqual(v.recoveryCodes.value,[])
    assert.equal(v.loading.value,false)
  }finally{f.dispose()}
})

test('same-account successful token rotation retains valid recovery codes until actual account switch',async()=>{
  const f=fixture(),v=f.view
  try{
    v.enableCode.value='fixture'
    await v.submitEnable()
    assert.equal(f.auth.token,'fixture-rotated')
    assert.deepEqual(v.recoveryCodes.value,['fixture-recovery'])
    f.switchAccount()
    assert.deepEqual(v.recoveryCodes.value,[])
    assert.equal(v.enableCode.value,'')
    assert.equal(v.loading.value,false)
  }finally{f.dispose()}
})

test('cancelled setup and unmounted component discard delayed QR generation',async()=>{
  for(const disposed of [false,true]){
    const qr=deferred(),started=deferred()
    const f=fixture({},()=>{started.resolve();return qr.promise}),v=f.view
    try{
      const pending=v.startSetup()
      await started.promise
      if(disposed)f.dispose()
      else v.cancelSetup()
      qr.resolve('cancelled-qr')
      await pending
      assert.equal(v.setupResult.value,null)
      assert.equal(v.qrcodeDataUrl.value,'')
      assert.equal(v.loading.value,false)
    }finally{if(!disposed)f.dispose()}
  }
})

test('stale regenerate/disable cannot publish output or release next-account operation',async()=>{
  const old=deferred(),current=deferred(),disabled=deferred()
  let count=0
  const f=fixture({regenerateRecoveryCodes:()=> (++count===1?old:current).promise,disable:()=>disabled.promise}),v=f.view
  try{
    v.regenerateCode.value='fixture'
    const pending=v.submitRegenerate()
    f.switchAccount()
    v.regenerateCode.value='fixture'
    const next=v.submitRegenerate()
    old.resolve(response({recovery_codes:['old-code']}))
    await pending
    assert.deepEqual(v.recoveryCodes.value,[])
    assert.equal(v.loading.value,true)
    current.resolve(response({recovery_codes:['current-code']}))
    await next
    assert.deepEqual(v.recoveryCodes.value,['current-code'])
    v.disableCode.value='fixture'
    const disabling=v.submitDisable()
    f.switchAccount('fixture-c')
    disabled.resolve(response({}))
    await disabling
    assert.equal(v.alert.value,null)
    assert.deepEqual(v.recoveryCodes.value,[])
  }finally{f.dispose()}
})
