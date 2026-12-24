import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {ref,computed} from 'vue'
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const response=data=>({data:{data}})
function fixture(overrides={}){
  const source=readFileSync(new URL('../src/views/Payment.vue',import.meta.url),'utf8')
  const extract=(from,to)=>{const i=source.indexOf(from),j=source.indexOf(to,i+from.length);assert.ok(i>=0&&j>i);return source.slice(i,j)}
  const guard=source.includes('let paymentViewEpoch =')?extract('let paymentViewEpoch =','const backLink ='):''
  const code=guard+extract('const loadOrder = async','const debouncedLoadOrder =')+extract('const loadLatestPayment = async','const buildPayRouteQuery =')+extract('const performPayment = async','const handlePayment =')+extract('const capturePaypalIfNeeded = async','const syncPaymentReturnIfNeeded =')
  const orderNoQuery=ref('A'),isGuest=ref(false),guestAuth=ref({email:'fixture@example.invalid',order_password:'fixture'})
  const order=ref(null),paymentResult=ref(null),cachedPayment=ref(null),latestLoaded=ref(false),loading=ref(false),submitting=ref(false),error=ref(''),guestAuthError=ref('')
  const orderPaymentChannels=ref([]),orderPaymentChannelsLoaded=ref(false),orderPaymentChannelsRequestId=ref(0),selectedChannelId=ref(null),openedPayWindow=ref(false),useBalance=ref(false)
  const auth={token:'fixture-account-a'},localStorage={getItem:()=>auth.token}
  const stats={poll:0,capture:0,open:0,redirect:0},returns={read:0,replace:0}
  const capturing=ref(false),paymentProviderType=ref('official'),paymentChannelType=ref('paypal')
  const userOrderAPI={detail:async no=>response({order_no:no,status:'pending_payment'}),...overrides.userOrder}
  const guestOrderAPI={detail:async no=>response({order_no:no,status:'pending_payment'}),...overrides.guestOrder}
  const paymentAPI={latest:async()=>response({}),create:async()=>response({}),capture:async()=>response({}),...overrides.payment}
  const args={orderNoQuery,isGuest,guestAuth,order,paymentResult,cachedPayment,latestLoaded,loading,submitting,error,guestAuthError,orderPaymentChannels,
    orderPaymentChannelsLoaded,orderPaymentChannelsRequestId,selectedChannelId,openedPayWindow,useBalance,userAuthStore:auth,localStorage,userOrderAPI,guestOrderAPI,paymentAPI,
    orderNoResolved:computed(()=>order.value?.order_no||orderNoQuery.value),hasGuestAuth:computed(()=>Boolean(guestAuth.value.email&&guestAuth.value.order_password)),
    orderCanceled:ref(false),orderExpired:ref(false),requiresOnlineChannel:ref(false),selectedChannelAmountHint:ref(''),payLink:computed(()=>paymentResult.value?.pay_url||''),
    startPolling:()=>stats.poll++,stopPolling:()=>{},startCountdown:()=>{},stopCountdown:()=>{},
    captureCurrentPayment:()=>{stats.capture++;return Promise.resolve()},openPayLinkInCompatibleWindow:()=>stats.open++,redirectToOrderDetail:()=>stats.redirect++,
    debouncedLoadOrder:async()=>{returns.read++},loadWallet:async()=>{},t:key=>key, window:{scrollTo(){}},ref,computed,
    capturing,paymentProviderType,paymentChannelType,currentPaymentID:()=>Number(paymentResult.value?.payment_id||0),
    readRouteQueryValue:key=>['pp_return','stripe_return'].includes(key)?'1':'',route:{path:'/payment'},router:{replace:async()=>{returns.replace++}},buildPayRouteQuery:()=>({order_no:orderNoQuery.value})}
  const view=new Function(...Object.keys(args),stripTypeScriptTypes(code)+'\nreturn {loadOrder,loadLatestPayment,performPayment,capturePaypalIfNeeded,captureStripeIfNeeded,mark:()=>{if(typeof markVerifiedOrderScope==="function")markVerifiedOrderScope(capturePaymentView())},invalidate:typeof invalidatePaymentView==="function"?invalidatePaymentView:()=>{}}')(...Object.values(args))
  const navigate=(no,guest=false)=>{view.invalidate();orderNoQuery.value=no;isGuest.value=guest;order.value=null;paymentResult.value=null;cachedPayment.value=null;latestLoaded.value=false}
  return {...args,...view,stats,returns,navigate}
}

test('payment order route change discards old detail and does not reanimate stale payment state',async()=>{
  const old=deferred(),next=deferred()
  const f=fixture({userOrder:{detail:no=>no==='A'?old.promise:next.promise}})
  const a=f.loadOrder()
  f.navigate('B')
  const b=f.loadOrder()
  old.resolve(response({order_no:'A',status:'pending_payment'}))
  await a
  assert.equal(f.order.value,null)
  assert.equal(f.loading.value,true)
  next.resolve(response({order_no:'B',status:'pending_payment'}))
  await b
  assert.equal(f.order.value.order_no,'B')
  assert.equal(f.loading.value,false)
})

test('old latest payment response must not open a payment URL or initiate capture after route or proof changes',async()=>{
  const old=deferred()
  const f=fixture({payment:{latest:()=>old.promise}})
  f.order.value={order_no:'A',status:'pending_payment'}
  f.mark()
  const pending=f.loadLatestPayment()
  f.navigate('B')
  f.order.value={order_no:'B',status:'pending_payment'}
  f.mark()
  old.resolve(response({order_no:'A',pay_url:'https://example.invalid/fixture',interaction_mode:'redirect',payment_id:1}))
  await pending
  assert.equal(f.paymentResult.value,null)
  assert.deepEqual(f.stats,{poll:0,capture:0,open:0,redirect:0})
})

test('obsolete create-payment response cannot publish, redirect or capture under newly selected order',async()=>{
  const old=deferred()
  let creates=0
  const f=fixture({payment:{create:()=>{creates++;return old.promise}}})
  f.order.value={order_no:'A',status:'pending_payment'}
  f.mark()
  const pending=f.performPayment()
  f.navigate('B')
  f.order.value={order_no:'B',status:'pending_payment'}
  f.mark()
  old.resolve(response({pay_url:'https://example.invalid/fixture',interaction_mode:'redirect',payment_id:1}))
  await pending
  assert.equal(creates,1)
  assert.equal(f.paymentResult.value,null)
  assert.deepEqual(f.stats,{poll:0,capture:0,open:0,redirect:0})
  assert.equal(f.submitting.value,false)
})


test('guest proof or account change invalidates the displayed order before any new create dispatch',async()=>{
  let calls=0
  const f=fixture({payment:{create:async()=>{calls++;return response({})}},guestOrder:{createPayment:async()=>{calls++;return response({})}}})
  f.isGuest.value=true
  f.order.value={order_no:'A',status:'pending_payment'}
  f.mark()
  f.guestAuth.value.order_password='changed-proof'
  await f.performPayment()
  assert.equal(calls,0)
  f.navigate('B',false)
  f.order.value={order_no:'B',status:'pending_payment'}
  f.mark()
  f.userAuthStore.token='fixture-account-b'
  await f.performPayment()
  assert.equal(calls,0)
})

test('provider capture identifier rejects malformed or rounded payment IDs',()=>{
  const source=readFileSync(new URL('../src/views/Payment.vue',import.meta.url),'utf8')
  const start=source.indexOf('const currentPaymentID =')
  const end=source.indexOf('const paymentProviderType =',start)
  const paymentResult=ref(null)
  const mapper=new Function('paymentResult',stripTypeScriptTypes(source.slice(start,end))+'\nreturn currentPaymentID')(paymentResult)
  for(const id of ['1e3',' 1','1.2','01','9007199254740993',9007199254740992,1.2,0,-2,{}]){
    paymentResult.value={payment_id:id,id:12}
    assert.equal(mapper(),0)
  }
  paymentResult.value={payment_id:'42'}
  assert.equal(mapper(),42)
  paymentResult.value={id:42}
  assert.equal(mapper(),42)
})


test('old PayPal or Stripe capture completion does not reload or rewrite new route',async()=>{
  for(const channel of ['paypal','stripe']){
    const pending=deferred()
    let requested=0
    const f=fixture({payment:{capture:id=>{requested++;assert.equal(id,1);return pending.promise}}})
    f.paymentChannelType.value=channel
    f.order.value={order_no:'A',status:'pending_payment'}
    f.mark()
    f.paymentResult.value={payment_id:1}
    const running=channel==='paypal'?f.capturePaypalIfNeeded():f.captureStripeIfNeeded()
    assert.equal(requested,1)
    f.navigate('B')
    f.order.value={order_no:'B',status:'pending_payment'}
    f.mark()
    pending.resolve(response({}))
    await running
    assert.deepEqual(f.returns,{read:0,replace:0})
    assert.equal(f.capturing.value,false)
  }
})
