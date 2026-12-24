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
  return true
}

function withCredentials(init?:RequestInit):RequestInit{
  return {credentials:'include',...(init||{})}
}

window.fetch=async(input,init)=>{
  const generation=authGeneration
  const response=await originalFetch(input,withCredentials(init))
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url
  if(response.status===401&&generation===authGeneration&&url.includes('/api/koshop-seller/')&&!url.includes('/auth/')){
    replaceAuthenticatedUser(null,true)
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
  if(sequence!==authCheckSequence||generation!==authGeneration)return Boolean(currentUser.value)
  replaceAuthenticatedUser(user)
  if(!currentUser.value&&location.pathname!='/login')navigate('/login')
  if(currentUser.value&&location.pathname==='/login')navigate('/')
  return Boolean(currentUser.value)
}

export async function logout(){
  const generation=authGeneration
  if(logoutGeneration===generation)return false
  logoutGeneration=generation
  logoutPending.value=true
  logoutError.value=''
  try{
    const r=await originalFetch('/api/koshop-seller/auth/logout',withCredentials({method:'POST',signal:AbortSignal.timeout(10000)}))
    const j=await r.json().catch(()=>null)
    if(generation!==authGeneration)return false
    if(!r.ok||j?.ok!==true){
      logoutError.value='退出登录结果尚未确认，请重试。'
      return false
    }
    replaceAuthenticatedUser(null,true)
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
