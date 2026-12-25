import {ref} from 'vue'
import {navigate} from './router'

export const authReady=ref(false)
export const currentUser=ref<any>(null)
export const sellerPageGeneration=ref(0)
export const authMessage=ref('')
export const logoutPending=ref(false)
export const logoutError=ref('')
let logoutGeneration:number|null=null

const originalFetch=window.fetch.bind(window)
let authGeneration=0
let authCheckSequence=0
let sessionBinding:string|null=null
const sessionBindingHeader='x-koshop-seller-session-binding'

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
  revalidateChangedSession()
  return true
}
function revalidateChangedSession(){
  // Unmount old account pages immediately, before verifying the shared cookie.
  replaceAuthenticatedUser(null,true)
  authReady.value=false
  logoutGeneration=null
  logoutPending.value=false
  logoutError.value=''
  authMessage.value=''
  void checkAuth()
}
window.addEventListener?.('storage',event=>{
  if(event.key===authChangeKey)synchronizeExternalAuth()
})

function replaceAuthenticatedUser(user:any, newSession=false){
  if(newSession || Boolean(currentUser.value)!==Boolean(user) || currentUser.value?.username!==user?.username){authGeneration++;sellerPageGeneration.value=authGeneration;sessionBinding=null}
  if(!user)sessionBinding=null
  currentUser.value=user
}

function validSellerUser(user:any){
  return Boolean(user&&typeof user==='object'&&!Array.isArray(user)&&typeof user.username==='string'&&user.username.trim())
}

function validSessionBinding(value:unknown):value is string{
  return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
}
export function acceptLogin(user:any,binding?:unknown){
  if(!validSellerUser(user)||binding!==undefined&&!validSessionBinding(binding))return false
  replaceAuthenticatedUser(user,true)
  sessionBinding=validSessionBinding(binding)?binding:null
  logoutGeneration=null
  logoutPending.value=false
  logoutError.value=''
  publishAuthChange()
  return true
}

function withCredentials(init?:RequestInit):RequestInit{
  return {credentials:'include',...(init||{}),redirect:'error'}
}
function withSessionBinding(input:RequestInfo|URL,init?:RequestInit):RequestInit{
  if(!sessionBinding)return withCredentials(init)
  const headers=new Headers(init?.headers??(typeof Request!=='undefined'&&input instanceof Request?input.headers:undefined))
  headers.set(sessionBindingHeader,sessionBinding)
  return withCredentials({...init,headers,redirect:'error'})
}
function sellerApiPath(url:string){
  try{
    const target=new URL(url,location.origin)
    return target.origin===location.origin&&target.pathname.startsWith('/api/koshop-seller/')?target.pathname:''
  }catch{return ''}
}
function staleSellerResponse(){
  return new DOMException('卖家登录状态已变更，请重新操作','AbortError')
}
function rejectedSessionBinding(response:Response){
  return response.status===409&&response.headers?.get('x-koshop-seller-session-changed')==='1'
}

window.fetch=async(input,init)=>{
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url
  const apiPath=sellerApiPath(url)
  const protectedRoute=Boolean(apiPath)&&(!apiPath.startsWith('/api/koshop-seller/auth/')||apiPath==='/api/koshop-seller/auth/logout')
  // Storage events are asynchronous. Check the shared marker before sending
  // protected requests so stale pages cannot act under a newly changed cookie.
  // authReady means the probe finished, not that a seller was verified.
  // Never let an absent local principal send a request using a shared cookie.
  if(protectedRoute&&(synchronizeExternalAuth()||!validSellerUser(currentUser.value))){
    throw Error('卖家登录状态已变更，请重新操作')
  }
  const generation=authGeneration
  let response:Response
  try{
    // Do not change unrelated or cross-origin requests' credential policy.
    response=await originalFetch(input,protectedRoute?withSessionBinding(input,init):apiPath?withCredentials(init):init)
  }catch(error){
    if(protectedRoute){synchronizeExternalAuth();if(generation!==authGeneration)throw staleSellerResponse()}
    throw error
  }
  if(protectedRoute){
    synchronizeExternalAuth()
    // A completed response for the previous view may contain private seller
    // data or a committed mutation. Do not deliver it to the new view; the
    // original pending request remains available for exact reconciliation.
    if(generation!==authGeneration){
      try{void response.body?.cancel().catch(()=>{})}catch{}
      throw staleSellerResponse()
    }
  }
  if(protectedRoute&&generation===authGeneration&&rejectedSessionBinding(response)){revalidateChangedSession();return response}
  if(response.status===401&&generation===authGeneration&&protectedRoute){
    replaceAuthenticatedUser(null,true)
    publishAuthChange()
    authMessage.value='登录已过期，请重新登录'
    navigate('/login')
  }
  return response
}

export async function checkAuth(expected?:{username:string;binding?:unknown}){
  const generation=authGeneration, sequence=++authCheckSequence
  let user:any=null,binding:string|null=null
  try{
    const r=await originalFetch('/api/koshop-seller/auth/me',withCredentials({signal:AbortSignal.timeout(15000)}))
    const j=await r.json().catch(()=>({}))
    if(r.ok&&j?.ok===true&&validSellerUser(j.user)&&(!Object.hasOwn(j,'sessionBinding')||validSessionBinding(j.sessionBinding))){
      user=j.user
      binding=validSessionBinding(j.sessionBinding)?j.sessionBinding:null
    }
  }catch{
    user=null
  }finally{
    if(sequence===authCheckSequence)authReady.value=true
  }

  // An older auth/me response must not replace a newer session or result.
  if(synchronizeExternalAuth())return false
  if(sequence!==authCheckSequence||generation!==authGeneration)return expected?false:Boolean(currentUser.value)
  if(expected&&(!user||user.username!==expected.username||(expected.binding!==undefined&&binding!==expected.binding))){
    replaceAuthenticatedUser(null,true)
    authMessage.value='登录账户或会话与请求不匹配，请重新登录'
    if(location.pathname!=='/login')navigate('/login')
    return false
  }
  replaceAuthenticatedUser(user,binding!==sessionBinding)
  sessionBinding=binding
  if(!currentUser.value&&location.pathname!='/login')navigate('/login')
  if(currentUser.value&&location.pathname==='/login')navigate('/')
  return Boolean(currentUser.value)
}

// A login response does not authorize the page until the shared cookie
// has been verified against that exact user and, when supplied, binding.
export function captureSellerLoginAttempt(){
  synchronizeExternalAuth()
  const generation=authGeneration
  return ()=>!synchronizeExternalAuth()&&generation===authGeneration
}
export async function confirmSellerLogin(user:any,binding:unknown,isCurrent:()=>boolean){
  if(!validSellerUser(user)||(binding!==undefined&&!validSessionBinding(binding))||!isCurrent())return false
  if(!await checkAuth({username:user.username,binding}))return false
  if(synchronizeExternalAuth()||currentUser.value?.username!==user.username||(binding!==undefined&&sessionBinding!==binding))return false
  logoutGeneration=null
  logoutPending.value=false
  logoutError.value=''
  publishAuthChange()
  return true
}

export async function logout(){
  if(synchronizeExternalAuth()||!validSellerUser(currentUser.value))return false
  const generation=authGeneration
  if(logoutGeneration===generation)return false
  logoutGeneration=generation
  logoutPending.value=true
  logoutError.value=''
  try{
    const r=await originalFetch('/api/koshop-seller/auth/logout',withSessionBinding('/api/koshop-seller/auth/logout',{method:'POST',signal:AbortSignal.timeout(10000)}))
    const j=await r.json().catch(()=>null)
    if(synchronizeExternalAuth()||generation!==authGeneration)return false
    if(rejectedSessionBinding(r)){revalidateChangedSession();return false}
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
