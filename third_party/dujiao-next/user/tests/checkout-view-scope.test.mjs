import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {ref,computed} from 'vue'
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const response=data=>({data:{data}})
const quote=(amount='10.00')=>({total_amount:amount,original_amount:amount,currency:'CNY',items:[{product_id:1,sku_id:1,total_price:amount}]})
function fixture(overrides={}){
  const source=readFileSync(new URL('../src/views/Checkout.vue',import.meta.url),'utf8')
  const extract=(from,to)=>{const i=source.indexOf(from),j=source.indexOf(to,i+from.length);assert.ok(i>=0&&j>i);return source.slice(i,j)}
  const helpers=extract('const buildItemsPayload =','const loadOrderPaymentChannels =')
  const code=helpers+extract('const loadPreview = async','const debouncedLoadPreview =')+
    extract('const loadPreviewNow = async','\nwatch(')
  const cartItems=ref([{productId:1,skuId:1,quantity:1,fulfillmentType:'auto'}])
  const isBuyNowMode=ref(false),auth={isAuthenticated:true,token:'fixture-a'},checkoutMode=ref('guest')
  const storage=new Map([['user_token','fixture-a']])
  const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value))}
  const guestEmail=ref('fixture@example.invalid'),guestPassword=ref('fixture-proof'),preview=ref(null),previewError=ref(''),previewRequestId=ref(0),
    previewLoading=ref(false),syncingStock=ref(false),couponRefreshing=ref(false),normalizedCouponCode=ref(''),manualFormFingerprint=ref('{}'),
    orderPaymentChannels=ref([]),orderPaymentChannelsRequestId=ref(0),submitting=ref(false),submitAttempted=ref(false),error=ref(''),
    selectedChannelId=ref(2),useBalance=ref(false),expectedOnlinePayCents=ref(1000),expectedWalletPaidCents=ref(0)
  const calls={create:[],routes:[],clear:0,guestCreate:[]}
  const userOrderAPI={preview:async()=>response(quote()),createAndPay:async payload=>{calls.create.push(payload);return response({order_no:'synthetic-order'})},...overrides.userOrder}
  const guestOrderAPI={preview:async()=>response(quote()),createAndPay:async payload=>{calls.guestCreate.push(payload);return response({order_no:'synthetic-guest'})},...overrides.guestOrder}
  const noop=Object.assign(()=>Promise.resolve(),{cancel(){}})
  const args={cartItems,isBuyNowMode,userAuthStore:auth,checkoutMode,guestEmail,guestPassword,preview,previewError,previewRequestId,previewLoading,syncingStock,couponRefreshing,normalizedCouponCode,manualFormFingerprint,
    orderPaymentChannels,orderPaymentChannelsRequestId,submitting,submitAttempted,error,selectedChannelId,useBalance,expectedOnlinePayCents,expectedWalletPaidCents,
    isGuestCheckout:computed(()=>!auth.isAuthenticated&&checkoutMode.value==='guest'),guestEmailValid:ref(true),itemStockExceeded:()=>false,itemMinNotMet:()=>false,
    normalizeSkuId:value=>value,buildManualFormDataPayload:()=>({}),getAffiliateAttributionSnapshot:overrides.affiliateSnapshot||(()=>({code:'',visitorKey:''})),userOrderAPI,guestOrderAPI,
    debouncedLoadOrderPaymentChannels:noop,debouncedLoadPreview:noop,loadOrderPaymentChannels:async()=>true,
    cartStore:{clear:()=>{calls.clear++;cartItems.value=[]}},buyNowStore:{clear:()=>{calls.clear++;cartItems.value=[]}},router:{push:path=>calls.routes.push(path)},
    canSubmit:computed(()=>!submitting.value),canSubmitInputs:ref(true),submitBlockedReason:ref(''),requiresOnlineChannel:ref(true),
    guestCaptchaEnabled:ref(false),captchaProvider:ref('none'),guestImageCaptchaRef:ref(null),guestTurnstileRef:ref(null),guestTurnstileToken:ref(''),getGuestCaptchaPayload:()=>undefined,
    amountToCents:raw=>raw==null?null:Number.isFinite(Number(raw))?Math.round(Number(raw)*100):null,
    localStorage,paymentChannels:ref([{id:2,fee_rate:'0',fixed_fee:'0'}]),t:key=>key,ref,computed}
  const view=new Function(...Object.keys(args),stripTypeScriptTypes(code)+'\nreturn {loadPreview,handleSubmit,invalidate:typeof invalidateCheckoutInput==="function"?invalidateCheckoutInput:()=>{}}')(...Object.values(args))
  function switchAccount(){auth.token='fixture-b';storage.set('user_token','fixture-b');view.invalidate()}
  return {...args,...view,calls,switchAccount}
}

test('obsolete preview cannot restore a quote after cart becomes invalid during debounce',async()=>{
  const a=deferred()
  const f=fixture({userOrder:{preview:()=>a.promise}})
  const pending=f.loadPreview()
  f.cartItems.value=[]
  await f.loadPreview()
  a.resolve(response(quote()))
  await pending
  assert.equal(f.preview.value,null)
  assert.equal(f.previewLoading.value,false)
})

test('account change while submit refreshes preview must not dispatch creation for new account',async()=>{
  let reads=0
  const a=deferred()
  const f=fixture({userOrder:{preview:()=>++reads===1?Promise.resolve(response(quote())):a.promise}})
  await f.loadPreview()
  const pending=f.handleSubmit()
  f.switchAccount()
  a.resolve(response(quote()))
  await pending
  assert.equal(f.calls.create.length,0)
  assert.equal(f.calls.clear,0)
  assert.deepEqual(f.calls.routes,[])
})

test('late successful order receipt cannot clear a changed cart or navigate its current view',{timeout:5000},async()=>{
  const create=deferred(),started=deferred()
  let creates=0
  const f=fixture({userOrder:{createAndPay:()=>{creates++;started.resolve();return create.promise}}})
  await f.loadPreview()
  const pending=f.handleSubmit()
  await started.promise
  f.cartItems.value=[{productId:2,skuId:2,quantity:2}]
  create.resolve(response({order_no:'synthetic-old-order'}))
  await pending
  assert.equal(creates,1)
  assert.equal(f.calls.clear,0)
  assert.equal(f.cartItems.value[0].productId,2)
  assert.deepEqual(f.calls.routes,[])
})

test('fresh quote change must be reviewed instead of submitting an unseen total',async()=>{
  let reads=0
  const f=fixture({userOrder:{preview:async()=>response(quote(++reads===1?'10.00':'11.00'))}})
  await f.loadPreview()
  await f.handleSubmit()
  assert.equal(f.calls.create.length,0)
  assert.equal(f.preview.value.total_amount,'11.00')
  assert.equal(f.calls.clear,0)
})


test('current unchanged checkout produces one order and clears only its own source',async()=>{
  const f=fixture()
  await f.loadPreview()
  await f.handleSubmit()
  assert.equal(f.calls.create.length,1)
  assert.equal(f.calls.clear,1)
  assert.deepEqual(f.calls.routes,['/pay?order_no=synthetic-order'])
})
test('channel terms change while refreshing quote requires review even if channel ID stays the same',async()=>{
  const changed=deferred()
  let reads=0
  const f=fixture({userOrder:{preview:()=>++reads===1?Promise.resolve(response(quote())):changed.promise}})
  await f.loadPreview()
  const pending=f.handleSubmit()
  f.paymentChannels.value=[{id:2,fee_rate:'1',fixed_fee:'0'}]
  changed.resolve(response(quote()))
  await pending
  assert.equal(f.calls.create.length,0)
  assert.equal(f.error.value,'checkout.errors.quoteChanged')
})

test('guest proof changed after create does not save replacement proof, clear cart or navigate old receipt',{timeout:5000},async()=>{
  const pendingReceipt=deferred(),started=deferred()
  let captured
  const f=fixture({guestOrder:{createAndPay:payload=>{captured=payload;started.resolve();return pendingReceipt.promise}}})
  f.userAuthStore.isAuthenticated=false
  f.userAuthStore.token=''
  f.localStorage.setItem('user_token','')
  await f.loadPreview()
  const pending=f.handleSubmit()
  await started.promise
  f.guestPassword.value='replacement-proof'
  pendingReceipt.resolve(response({order_no:'synthetic-guest-order'}))
  await pending
  assert.equal(captured.order_password,'fixture-proof')
  assert.equal(f.calls.clear,0)
  assert.deepEqual(f.calls.routes,[])
  assert.equal(f.localStorage.getItem('guest_order_auth'),null)
})


test('checkout preview and create carry each coherent referral snapshot as a pair',async()=>{
  const previews=[]
  const f=fixture({
    affiliateSnapshot:()=>({code:'FIXTURE',visitorKey:'fixture-visitor'}),
    userOrder:{preview:async payload=>{previews.push(payload);return response(quote())}},
  })
  await f.loadPreview()
  await f.handleSubmit()
  assert.ok(previews.length>=2)
  for(const payload of [...previews,...f.calls.create]){
    assert.equal(payload.affiliate_code,'FIXTURE')
    assert.equal(payload.affiliate_visitor_key,'fixture-visitor')
  }
  assert.equal(f.calls.create.length,1)
})
