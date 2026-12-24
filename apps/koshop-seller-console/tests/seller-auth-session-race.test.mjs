import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

function authFixture(){
  const raw=readFileSync(new URL('../src/auth.ts',import.meta.url),'utf8')
  const code=stripTypeScriptTypes(raw.replace(/^import.*$/gm,'').replace(/export /g,''))
  const calls=[],navigation=[]
  const window={fetch:(url,init)=>new Promise(resolve=>calls.push({url,init,resolve}))}
  const location={pathname:'/'}
  const auth=new Function('ref','navigate','window','location',code+
    ';return {currentUser,authReady,authMessage,checkAuth,logout,accept:typeof acceptLogin==="function"?acceptLogin:user=>{currentUser.value=user}}')(
    value=>({value}),path=>{navigation.push(path);location.pathname=path},window,location)
  return {...auth,window,location,calls,navigation}
}
const response=(status,user)=>({status,ok:status===200,json:async()=>({user})})

test('stale protected request 401 cannot log out a newer seller session',async()=>{
  const f=authFixture()
  f.accept({username:'first'})
  const old=f.window.fetch('/api/koshop-seller/messages')
  f.accept({username:'second'})
  f.calls[0].resolve(response(401,null))
  await old
  assert.equal(f.currentUser.value.username,'second')
  assert.deepEqual(f.navigation,[])
  const current=f.window.fetch('/api/koshop-seller/messages')
  f.calls[1].resolve(response(401,null))
  await current
  assert.equal(f.currentUser.value,null)
  assert.deepEqual(f.navigation,['/login'])
})

test('stale auth checks and logout responses cannot supersede a newer login',async()=>{
  const f=authFixture()
  f.accept({username:'first'})
  const old=f.checkAuth(), newer=f.checkAuth()
  f.calls[1].resolve(response(200,{username:'first'}));await newer
  f.accept({username:'second'})
  f.calls[0].resolve(response(200,{username:'first'}));await old
  assert.equal(f.currentUser.value.username,'second')
  const logout=f.logout()
  f.accept({username:'third'})
  f.calls[2].resolve(response(200,null));await logout
  assert.equal(f.currentUser.value.username,'third')
  assert.deepEqual(f.navigation,[])
})

test('login submit blocks a second form submission and does not navigate after failed auth verification',async()=>{
  const raw=readFileSync(new URL('../src/pages/LoginPage.vue',import.meta.url),'utf8')
  const code=stripTypeScriptTypes(raw.slice(raw.indexOf('async function submit('),raw.indexOf('</script>')))
  const calls=[],navigation=[]
  const state={username:{value:'fixture'},password:{value:'synthetic'},loading:{value:false},message:{value:''},authMessage:{value:''},currentUser:{value:null}}
  const fetch=(url,init)=>new Promise(resolve=>calls.push({url,init,resolve}))
  const acceptLogin=user=>{state.currentUser.value=user}
  const checkAuth=async()=>false
  const submit=new Function('username','password','loading','message','authMessage','currentUser','acceptLogin','checkAuth','navigate','fetch',code+';return submit')(
    state.username,state.password,state.loading,state.message,state.authMessage,state.currentUser,acceptLogin,checkAuth,path=>navigation.push(path),fetch)
  const first=submit(),second=submit()
  assert.equal(calls.length,1)
  calls[0].resolve({ok:true,json:async()=>({ok:true,user:{username:'fixture'}})})
  await Promise.all([first,second])
  assert.equal(state.message.value,'登录状态验证失败，请重试')
  assert.deepEqual(navigation,[])
})
