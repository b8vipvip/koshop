import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {ref,computed,reactive,watch} from 'vue'
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const response=data=>({data:{data}})
function fixture(overrides={}){
 const source=readFileSync(new URL('../src/views/personal/WalletPanel.vue',import.meta.url),'utf8')
 const extract=(from,to)=>{const i=source.indexOf(from),j=source.indexOf(to,i+from.length);assert.ok(i>=0&&j>i);return source.slice(i,j)}
 const guard=source.includes('let walletEpoch =')?extract('let walletEpoch =','const hasChannels ='):''
 const code=guard+extract('const loadWallet = async','const changePage =')
 const auth=reactive({token:'fixture-a'}),localStorage={getItem:()=>auth.token},wallet=ref(null),transactions=ref([]),loading=ref(false),recharging=ref(false),
   pagination=ref({page:1,page_size:20,total:0,total_page:1}),walletAlert=ref(null),rechargeForm=reactive({amount:'10.00',channelId:2,remark:'fixture'}),
   channels=ref([{id:2,fee_rate:'0',fixed_fee:'0'}]),channelsResolvedAmount=ref('10.00'),channelLoading=ref(false),channelFetchSeq=ref(0),channelFetchTimer=ref(null)
 const calls={recharges:[],routes:[]}
 const walletAPI={account:async()=>response({balance:'10.00'}),transactions:async()=>response([{id:'fixture'}]),recharge:async data=>{calls.recharges.push(data);return response({recharge:{recharge_no:'synthetic'}})},...overrides}
 const args={userAuthStore:auth,localStorage,wallet,transactions,loading,recharging,pagination,walletAlert,rechargeForm,channels,channelsResolvedAmount,channelLoading,channelFetchSeq,channelFetchTimer,
  selectedChannel:computed(()=>channels.value.find(item=>item.id===rechargeForm.channelId)),selectedChannelAmountHint:ref(''),walletAPI,
  router:{push:path=>calls.routes.push(path)},amountToCents:raw=>Number(raw)*100,t:key=>key,ref,computed,reactive,watch,window:{clearTimeout(){}}}
 const view=new Function(...Object.keys(args),stripTypeScriptTypes(code)+'\nreturn {loadWallet,loadTransactions,handleRecharge,invalidate:typeof invalidateWalletView==="function"?invalidateWalletView:()=>{}}')(...Object.values(args))
 return {...args,...view,calls,switchAccount:()=>{auth.token='fixture-b';view.invalidate()}}
}
test('old account wallet balance and transaction page cannot overwrite replacement account',async()=>{
 const oldWallet=deferred(),oldRows=deferred()
 let a=0,b=0
 const f=fixture({account:()=>++a===1?oldWallet.promise:Promise.resolve(response({balance:'20.00'})),transactions:()=>++b===1?oldRows.promise:Promise.resolve(response([{id:'b'}]))})
 const old=[f.loadWallet(),f.loadTransactions(1)]
 f.switchAccount()
 await Promise.all([f.loadWallet(),f.loadTransactions(1)])
 oldWallet.resolve(response({balance:'10.00'}));oldRows.resolve(response([{id:'a'}]))
 await Promise.all(old)
 assert.equal(f.wallet.value.balance,'20.00')
 assert.equal(f.transactions.value[0].id,'b')
})
test('old recharge result cannot clear replacement account form or navigate to its receipt',async()=>{
 const old=deferred(),started=deferred()
 const f=fixture({recharge:()=>{started.resolve();return old.promise}})
 const pending=f.handleRecharge()
 await started.promise
 f.switchAccount()
 f.rechargeForm.amount='25.00'
 f.rechargeForm.remark='new'
 old.resolve(response({recharge:{recharge_no:'synthetic-old'}}))
 await pending
 assert.equal(f.rechargeForm.amount,'25.00')
 assert.equal(f.rechargeForm.remark,'new')
 assert.deepEqual(f.calls.routes,[])
})
test('recharge must not dispatch stale channel selection from another amount before quote refresh',async()=>{
 const f=fixture()
 f.rechargeForm.amount='100.00'
 await f.handleRecharge()
 assert.equal(f.calls.recharges.length,0)
})


test('same account edited and restored amount still protects replacement form from old receipt',async()=>{
 const pending=deferred(),started=deferred()
 const f=fixture({recharge:()=>{started.resolve();return pending.promise}})
 const running=f.handleRecharge()
 await started.promise
 f.rechargeForm.amount='20.00'
 f.rechargeForm.amount='10.00'
 pending.resolve(response({recharge:{recharge_no:'synthetic-earlier'}}))
 await running
 assert.equal(f.rechargeForm.amount,'10.00')
 assert.deepEqual(f.calls.routes,[])
})
