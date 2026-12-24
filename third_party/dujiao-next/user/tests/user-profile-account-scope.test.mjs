import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {computed,reactive,ref,watch,effectScope} from 'vue'

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
function response(data,pagination){return {data:{data,pagination}}}
function fixture(overrides={}){
  const auth=reactive({token:'synthetic-account-a'})
  const synchronized=[]
  auth.syncUserProfile=data=>synchronized.push(data)
  const profileAPI={
    current:async()=>response({id:'1',email:'fixture-a@example.invalid'}),
    updateProfile:async()=>response({id:'1',nickname:'fixture-a'}),
    changeEmail:async()=>response({id:'1',email:'fixture-a@example.invalid'}),
    changePassword:async()=>response({}),sendChangeEmailCode:async()=>response({}),
    loginLogs:async()=>response([{id:'a-log'}]),
    getTelegramBinding:async()=>response({bound:true,provider_user_id:'a-binding'}),
    bindTelegram:async()=>response({bound:true,provider_user_id:'a-binding'}),
    bindTelegramMiniApp:async()=>response({bound:true,provider_user_id:'a-binding'}),
    unbindTelegram:async()=>response({}),...overrides.profile
  }
  const ordersAPI={list:async()=>response([{id:1,order_no:'a-order'}],{total:1}),...overrides.orders}
  const memberLevelAPI={list:async()=>response([{id:1,sort_order:1}])}
  const source=readFileSync(new URL('../src/stores/userProfile.ts',import.meta.url),'utf8')
    .replace(/^import type \{\n[\s\S]*?\} from '\.\.\/api'\n/m,'')
    .replace(/^import .*$/gm,'').replace(/^export const /gm,'const ')
  const scope=effectScope()
  const store=scope.run(()=>new Function('defineStore','computed','ref','watch','useUserAuthStore','memberLevelAPI','userOrderAPI','userProfileAPI',
    stripTypeScriptTypes(source)+'\nreturn useUserProfileStore()')((_name,setup)=>setup,computed,ref,watch,()=>auth,memberLevelAPI,ordersAPI,profileAPI))
  return {store,auth,synchronized,dispose:()=>scope.stop()}
}

test('account switch immediately clears cached private profile, orders, logs and binding but not public levels',async()=>{
  const f=fixture(),s=f.store
  try{
    await Promise.all([s.loadProfile(),s.loadRecentOrders(),s.loadRecentLoginLogs(),s.loadTelegramBinding(),s.loadMemberLevels()])
    assert.equal(s.profile.value.id,'1')
    assert.equal(s.recentOrders.value.length,1)
    assert.equal(s.recentLoginLogs.value.length,1)
    assert.equal(s.telegramBinding.value.bound,true)
    f.auth.token='synthetic-account-b'
    assert.equal(s.profile.value,null)
    assert.deepEqual(s.recentOrders.value,[])
    assert.equal(s.ordersTotal.value,0)
    assert.deepEqual(s.recentLoginLogs.value,[])
    assert.equal(s.telegramBinding.value,null)
    assert.equal(s.memberLevels.value.length,1)
  }finally{f.dispose()}
})

test('old private successes and failures must not modify current account state or loading owners',async()=>{
  const oldProfile=deferred(),newProfile=deferred(),oldOrders=deferred(),newOrders=deferred(),oldMutation=deferred(),newMutation=deferred()
  let pc=0,oc=0,mc=0
  const f=fixture({profile:{current:()=> (++pc===1?oldProfile:newProfile).promise, changeEmail:()=> (++mc===1?oldMutation:newMutation).promise},orders:{list:()=> (++oc===1?oldOrders:newOrders).promise}}),s=f.store
  try{
    const a=[s.loadProfile(),s.loadRecentOrders(),s.changeEmail({})]
    f.auth.token='synthetic-account-b'
    const b=[s.loadProfile(),s.loadRecentOrders(),s.changeEmail({})]
    oldProfile.resolve(response({id:'1',email:'old@example.invalid'}))
    oldOrders.reject(new Error('old account failure'))
    oldMutation.reject(new Error('old mutation failure'))
    assert.deepEqual(await Promise.all(a),[false,false,false])
    assert.equal(s.profile.value,null)
    assert.equal(s.loadingProfile.value,true)
    assert.equal(s.loadingOrders.value,true)
    assert.equal(s.changingEmail.value,true)
    assert.equal(s.securityError.value,'')
    assert.deepEqual(f.synchronized,[])
    newProfile.resolve(response({id:'2'}))
    newOrders.resolve(response([{id:2,order_no:'b-order'}],{total:1}))
    newMutation.resolve(response({id:'2',email:'new@example.invalid'}))
    assert.deepEqual(await Promise.all(b),[true,true,true])
    assert.equal(s.profile.value.id,'2')
    assert.equal(s.recentOrders.value[0].order_no,'b-order')
    assert.equal(s.loadingProfile.value,false)
    assert.equal(s.loadingOrders.value,false)
    assert.equal(s.changingEmail.value,false)
    assert.ok(f.synchronized.every(row=>row.id==='2'))
  }finally{f.dispose()}
})

test('logout blocks private dispatch and invalidates old in-flight binding',async()=>{
  const pendingBinding=deferred()
  let calls=0
  const f=fixture({profile:{getTelegramBinding:()=>{calls++;return pendingBinding.promise}}}),s=f.store
  try{
    const running=s.loadTelegramBinding()
    f.auth.token=''
    const afterLogout=s.loadTelegramBinding()
    pendingBinding.resolve(response({bound:true,provider_user_id:'old-binding'}))
    assert.equal(await afterLogout,false)
    assert.equal(await running,false)
    assert.equal(calls,1)
    assert.equal(s.telegramBinding.value,null)
    assert.equal(s.loadingTelegramBinding.value,false)
  }finally{f.dispose()}
})

test('same-account replacement and A to B to A prevent obsolete profile completion',async()=>{
  const first=deferred(),second=deferred(),third=deferred(),fourth=deferred()
  const reads=[first,second,third,fourth]
  let count=0
  const f=fixture({profile:{current:()=>reads[count++].promise}}),s=f.store
  try{
    const old=s.loadProfile()
    const newest=s.loadProfile()
    first.resolve(response({id:'1',nickname:'old'}))
    assert.equal(await old,false)
    assert.equal(s.loadingProfile.value,true)
    second.resolve(response({id:'1',nickname:'new'}))
    assert.equal(await newest,true)
    assert.equal(s.profile.value.nickname,'new')
    const priorEpoch=s.loadProfile()
    f.auth.token='synthetic-account-b'
    f.auth.token='synthetic-account-a'
    const currentEpoch=s.loadProfile()
    third.resolve(response({id:'1',nickname:'prior epoch'}))
    assert.equal(await priorEpoch,false)
    assert.equal(s.profile.value,null)
    assert.equal(s.loadingProfile.value,true)
    fourth.resolve(response({id:'1',nickname:'current epoch'}))
    assert.equal(await currentEpoch,true)
    assert.equal(s.profile.value.nickname,'current epoch')
  }finally{f.dispose()}
})
