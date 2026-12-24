import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {ref,computed,reactive,watch,effectScope} from 'vue'
import {safePaymentNavigationURL} from '../src/utils/paymentNavigation.mjs'
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}}
const response=data=>({data:{data}})
const detail=(no,link='')=>({recharge:{recharge_no:no,status:'pending'},payment:{id:7,interaction_mode:'redirect',pay_url:link}})
function fixture(overrides={}){
 const route=reactive({params:{recharge_no:'A'}}),auth=reactive({token:'fixture-a'})
 const opened=[],captured=[],reads=[]
 const localStorage={getItem:()=>auth.token}
 const fakeWindow={setInterval:()=>1,open:(...args)=>opened.push(args)}
 const api={rechargeDetail:async no=>{reads.push(no);return response(detail(no))},captureRechargePayment:async id=>{captured.push(id);return response({})},...overrides}
 const source=readFileSync(new URL('../src/views/RechargeOrderDetail.vue',import.meta.url),'utf8').split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm,'')
 const scope=effectScope()
 let mount,unmount
 const view=scope.run(()=>new Function('ref','computed','watch','onMounted','onUnmounted','useRoute','useI18n','walletAPI','useTelegramMiniAppStore','useUserAuthStore','localStorage','window','clearInterval','QRCode','safePaymentNavigationURL','basisPointsToPercent','rateToBasisPoints',
 stripTypeScriptTypes(source)+'\nreturn {recharge,payment,loading,checkingPayment,loadDetail,refreshStatus,checkPayment,handleOpenPayLink}')(
 ref,computed,watch,fn=>{mount=fn},fn=>{unmount=fn},()=>route,()=>({t:key=>key}),api,()=>({isMiniApp:false,isReady:false}),()=>auth,localStorage,fakeWindow,()=>{}, {toDataURL:async()=>''},safePaymentNavigationURL,()=>'',()=>null))
 return {view,route,auth,opened,captured,reads,mount:()=>mount?.(),dispose:()=>{unmount?.();scope.stop()}}
}

test('late original recharge detail cannot publish or automatically open old payment after route switch',async()=>{
 const old=deferred()
 const f=fixture({rechargeDetail:no=>no==='A'?old.promise:Promise.resolve(response(detail('B')))})
 try{
  const pending=f.mount()
  f.route.params.recharge_no='B'
  old.resolve(response(detail('A','https://example.invalid/old')))
  await pending
  await Promise.resolve()
  assert.notEqual(f.view.recharge.value?.recharge_no,'A')
  assert.deepEqual(f.opened,[])
 }finally{f.dispose()}
})

test('late manual recharge capture cannot publish or refresh a replacement route',async()=>{
 const capture=deferred()
 const reads=[]
 const f=fixture({rechargeDetail:async no=>{reads.push(no);return response(detail(no))},captureRechargePayment:()=>capture.promise})
 try{
  await f.mount()
  const pending=f.view.checkPayment()
  f.route.params.recharge_no='B'
  const count=reads.length
  capture.resolve(response(detail('A','https://example.invalid/old')))
  await pending
  assert.notEqual(f.view.recharge.value?.recharge_no,'A')
  assert.equal(reads.length,count)
 }finally{f.dispose()}
})

test('recharge automatic/manual open reject invalid schemes and retain safe native user click',async()=>{
 for(const link of ['javascript:alert(1)','data:text/html,fixture','weixin://wxpay/bizpayurl?pr=fixture']){
  const f=fixture({rechargeDetail:async()=>response(detail('A',link))})
  try{
   await f.mount()
   assert.deepEqual(f.opened,[])
   f.view.handleOpenPayLink()
   assert.equal(f.opened.length,link.startsWith('weixin:')?1:0)
  }finally{f.dispose()}
 }
})
