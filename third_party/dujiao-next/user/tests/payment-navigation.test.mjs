import assert from 'node:assert/strict'
import test from 'node:test'
import {safePaymentNavigationURL} from '../src/utils/paymentNavigation.mjs'
test('payment navigation rejects executable, obfuscated and credential-bearing URL schemes',()=>{
  for(const value of ['javascript:alert(1)','data:text/html,fixture','file:///tmp/test','blob:https://example.invalid/x','//example.invalid','https://user:pass@example.invalid','https:\\example.invalid','https://example.invalid/\nfoo','intent://fixture','https://','https:example.invalid','ftp://example.invalid']){
    assert.equal(safePaymentNavigationURL(value),'')
    assert.equal(safePaymentNavigationURL(value,true),'')
  }
})
test('normal HTTP(S) links remain usable and known native payment apps require manual click',()=>{
  for(const value of ['https://example.invalid/pay?a=1','http://example.invalid/pay'])assert.equal(safePaymentNavigationURL(value,true),value)
  for(const value of ['weixin://wxpay/bizpayurl?pr=fixture','alipays://platformapi/startapp?appId=fixture','alipay://pay/fixture']){
    assert.equal(safePaymentNavigationURL(value,true),'')
    assert.equal(safePaymentNavigationURL(value,false),value)
  }
})

test('actual payment window handler gates auto navigation and manual native payment separately',async()=>{
  const {readFileSync}=await import('node:fs')
  const {stripTypeScriptTypes}=await import('node:module')
  const source=readFileSync(new URL('../src/views/Payment.vue',import.meta.url),'utf8')
  const start=source.indexOf('const openPayLinkInCompatibleWindow =')
  const end=source.indexOf('const handleOpenPayLink =',start)
  const opened=[],telegram=[],payLink={value:'javascript:fixture'},openedPayWindow={value:false},isTelegramMiniApp={value:true}
  const open=new Function('capturePaymentView','hasCurrentPaymentOrder','safePaymentNavigationURL','payLink','isTelegramMiniApp','telegramMiniAppStore','window','openedPayWindow',
    stripTypeScriptTypes(source.slice(start,end))+'\nreturn openPayLinkInCompatibleWindow')(
      ()=>()=>true,()=>true,safePaymentNavigationURL,payLink,isTelegramMiniApp,{openLink:url=>telegram.push(url)},{open:(...args)=>opened.push(args)},openedPayWindow)
  open(true);open(false)
  assert.deepEqual(opened,[])
  assert.deepEqual(telegram,[])
  assert.equal(openedPayWindow.value,false)
  payLink.value='weixin://wxpay/bizpayurl?pr=fixture'
  open(true)
  assert.equal(opened.length,0)
  open(false)
  assert.equal(opened.length,1)
  assert.equal(opened[0][2],'noopener,noreferrer')
  payLink.value='https://example.invalid/fixture'
  open(true)
  assert.deepEqual(telegram,['https://example.invalid/fixture'])
})
