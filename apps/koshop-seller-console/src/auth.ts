import {ref} from 'vue'
import {navigate} from './router'

export const authReady=ref(false)
export const currentUser=ref<any>(null)
export const authMessage=ref('')
export const logoutPending=ref(false)
export const logoutError=ref('')
let logoutGeneration:number|null=null

const originalFetch=window.fetch.bind(window)
let authGeneration=0
let authCheckSequence=0

// Same-origin tabs share the HttpOnly seller cookie. Broadcast only an
// anonymous change marker, never account details, cookies or credentials.
const authChangeKey='koshop:seller-auth-change:v1'
function readAuthChange(){
  try{return window.localStorage?.getItem(authChangeKey)??null}catch{return null}
}
let observedAuthChange=readAuthChange()
let localChangeSequence=0
function publishAuthChange(){
  const marker=window.crypto?.randomUUID?.()??`${Date.now()}:${++localChangeSequence}:${Math.random()}`
  try{
    if(window.localStorage){window.localStorage.setItem(authChangeKey,marker);observedAuthChange=marker}
  }catch{}
}
function synchronizeExternalAuth(){
  const marker=readAuthChange()
  if(marker===null||marker===observedAuthChange)return false
  observedAuthChange=marker
  // Unmount old account pages immediately, before verifying the shared cookie.
  replaceAuthenticatedUser(null,true)
  authReady.value=false
  logoutGeneration=null
  logoutPending.value=false
  logoutError.value=''
  authMessage.value=''
  void checkAuth()
  return true
}
window.addEventListener?.('storage',event=>{
  if(event.key===authChangeKey)synchronizeExternalAuth()
})

function replaceAuthenticatedUser(user:any, newSession=false){
  if(newSession || Boolean(currentUser.value)!==Boolean(user) || currentUser.value?.username!==user?.username) authGeneration++
  currentUser.value=user
}

function validSellerUser(user:any){
  return Boolean(user&&typeof user==='object'&&!Array.isArray(user)&&typeof user.username==='string'&&user.username.trim())
}

export function acceptLogin(user:any){
  if(!validSellerUser(user))return false
  replaceAuthenticatedUser(user,true)
  logoutGeneration=null
  logoutPending.value=false
  logoutError.value=''
  publishAuthChange()
  return true
}

function withCredentials(init?:RequestInit):RequestInit{
  return {credentials:'include',...(init||{})}
}

window.fetch=async(input,init)=>{
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url
  const protectedRoute=url.includes('/api/koshop-seller/')&&!url.includes('/auth/')
  // Storage events are asynchronous. Check the shared marker before sending
  // protected requests so stale pages cannot act under a newly changed cookie.
  if(protectedRoute&&(synchronizeExternalAuth()||!authReady.value&&!currentUser.value)){
    throw Error('卖家登录状态已变更，请重新操作')
  }
  const generation=authGeneration
  const response=await originalFetch(input,withCredentials(init))
  if(protectedRoute)synchronizeExternalAuth()
  if(response.status===401&&generation===authGeneration&&protectedRoute){
    replaceAuthenticatedUser(null,true)
    publishAuthChange()
    authMessage.value='登录已过期，请重新登录'
    navigate('/login')
  }
  return response
}

export async function checkAuth(){
  const generation=authGeneration, sequence=++authCheckSequence
  let user:any=null
  try{
    const r=await originalFetch('/api/koshop-seller/auth/me',withCredentials())
    const j=await r.json().catch(()=>({}))
    user=r.ok&&j?.ok===true&&validSellerUser(j.user)?j.user:null
  }catch{
    user=null
  }finally{
    if(sequence===authCheckSequence)authReady.value=true
  }

  // An older auth/me response must not replace a newer session or result.
  if(synchronizeExternalAuth())return false
  if(sequence!==authCheckSequence||generation!==authGeneration)return Boolean(currentUser.value)
  replaceAuthenticatedUser(user)
  if(!currentUser.value&&location.pathname!='/login')navigate('/login')
  if(currentUser.value&&location.pathname==='/login')navigate('/')
  return Boolean(currentUser.value)
}

export async function logout(){
  if(synchronizeExternalAuth()||!authReady.value&&!currentUser.value)return false
  const generation=authGeneration
  if(logoutGeneration===generation)return false
  logoutGeneration=generation
  logoutPending.value=true
  logoutError.value=''
  try{
    const r=await originalFetch('/api/koshop-seller/auth/logout',withCredentials({method:'POST',signal:AbortSignal.timeout(10000)}))
    const j=await r.json().catch(()=>null)
    if(synchronizeExternalAuth()||generation!==authGeneration)return false
    if(!r.ok||j?.ok!==true){
      logoutError.value='退出登录结果尚未确认，请重试。'
      return false
    }
    replaceAuthenticatedUser(null,true)
    publishAuthChange()
    navigate('/login')
    return true
  }catch{
    if(generation===authGeneration)logoutError.value='退出登录结果尚未确认，请重试。'
    return false
  }finally{
    if(logoutGeneration===generation){
      logoutGeneration=null
      logoutPending.value=false
    }
  }
}
