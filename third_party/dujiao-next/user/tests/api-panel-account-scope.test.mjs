import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import test from 'node:test'
import {ref,watch,computed,reactive,effectScope} from 'vue'
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const response=data=>({data:{data}})
const credential=(id=1)=>({id,api_key:'fixture-key-'+id,api_secret_tail:'tail',status:'approved',is_active:true})
function fixture(overrides={}){
  const auth=reactive({token:'fixture-a'})
  const values=new Map([['user_token','fixture-a']])
  const localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v))}
  let requests=0
  const api={getMy:async()=>response(credential()),apply:async()=>response({}),regenerate:async()=>{requests++;return response({api_secret:'synthetic-secret'})},
    updateStatus:async()=>response({}),...overrides}
  const source=readFileSync(new URL('../src/views/personal/ApiPanel.vue',import.meta.url),'utf8').split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm,'')
  const scope=effectScope()
  let mount,unmount
  const view=scope.run(()=>new Function('ref','computed','watch','onMounted','onBeforeUnmount','useI18n','apiCredentialAPI','useUserAuthStore','localStorage','pageAlertClass',
    stripTypeScriptTypes(source)+'\nreturn {loading,submitting,credential,panelAlert,newSecret,showConfirm,hasViewedSecret,loadCredential,handleApply,handleFirstGenerate,handleRegenerate,confirmRegenerate,handleToggleStatus}')(
      ref,computed,watch,fn=>{mount=fn},fn=>{unmount=fn},()=>({t:key=>key}),api,()=>auth,localStorage,()=>''))
  return {view,auth,localStorage,requests:()=>requests,mount:()=>mount?.(),switchAccount:()=>{localStorage.setItem('user_token','fixture-b');auth.token='fixture-b'},dispose:()=>{unmount?.();scope.stop()}}
}

test('first-use local marker is not permission to rotate an existing credential without confirmation',async()=>{
  const f=fixture(),v=f.view
  try{
    await v.loadCredential()
    await v.handleFirstGenerate()
    assert.equal(f.requests(),0)
    assert.equal(v.showConfirm.value,true)
    await v.confirmRegenerate()
    assert.equal(f.requests(),1)
    assert.equal(v.newSecret.value,'synthetic-secret')
    v.handleRegenerate()
    assert.equal(v.newSecret.value,'synthetic-secret','opening another confirmation must not discard the sole displayed secret')
  }finally{f.dispose()}
})

test('account change clears private key, one-time secret and pending confirmation; stale rotation cannot publish',async()=>{
  const rotation=deferred()
  const f=fixture({regenerate:()=>rotation.promise}),v=f.view
  try{
    await v.loadCredential()
    v.newSecret.value='old-displayed-secret'
    v.handleRegenerate()
    const pending=v.confirmRegenerate()
    f.switchAccount()
    assert.equal(v.credential.value,null)
    assert.equal(v.newSecret.value,'')
    assert.equal(v.showConfirm.value,false)
    rotation.resolve(response({api_secret:'old-late-secret'}))
    await pending
    assert.equal(v.newSecret.value,'')
    assert.equal(v.submitting.value,false)
    assert.equal(f.localStorage.getItem('api_secret_viewed'),null)
  }finally{f.dispose()}
})

test('late credential read from earlier account cannot overwrite current selection',async()=>{
  const old=deferred(),latest=deferred()
  let count=0
  const f=fixture({getMy:()=> (++count===1?old:latest).promise}),v=f.view
  try{
    const a=v.loadCredential()
    f.switchAccount()
    const b=v.loadCredential()
    old.resolve(response(credential(1)))
    await a
    assert.equal(v.credential.value,null)
    assert.equal(v.loading.value,true)
    latest.resolve(response(credential(2)))
    await b
    assert.equal(v.credential.value.id,2)
    assert.equal(v.loading.value,false)
  }finally{f.dispose()}
})

test('rotation receipt remains visible when marker write and metadata refresh fail',async()=>{
  let reads=0
  const f=fixture({getMy:async()=>{if(++reads===1)return response(credential());throw new Error('fixture metadata outage')}}),v=f.view
  try{
    await v.loadCredential()
    const original=f.localStorage.setItem
    f.localStorage.setItem=(key,value)=>{if(key==='api_secret_viewed')throw Error('fixture storage quota');original(key,value)}
    v.handleRegenerate()
    await v.confirmRegenerate()
    assert.equal(f.requests(),1)
    assert.equal(v.newSecret.value,'synthetic-secret')
    assert.equal(v.credential.value.id,1)
    assert.equal(v.panelAlert.value.level,'success')
  }finally{f.dispose()}
})

test('obsolete confirmation cannot dispatch regeneration on another account',async()=>{
  const f=fixture(),v=f.view
  try{
    await v.loadCredential()
    v.handleRegenerate()
    f.switchAccount()
    await v.confirmRegenerate()
    assert.equal(f.requests(),0)
    assert.equal(v.showConfirm.value,false)
  }finally{f.dispose()}
})
