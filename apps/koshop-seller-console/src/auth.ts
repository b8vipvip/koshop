import {ref} from 'vue'
import {navigate} from './router'

export const authReady=ref(false)
export const currentUser=ref<any>(null)
export const authMessage=ref('')

const originalFetch=window.fetch.bind(window)
let authGeneration=0
let authCheckSequence=0

function replaceAuthenticatedUser(user:any, newSession=false){
  if(newSession || Boolean(currentUser.value)!==Boolean(user) || currentUser.value?.username!==user?.username) authGeneration++
  currentUser.value=user
}

export function acceptLogin(user:any){
  replaceAuthenticatedUser(user,true)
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
    user=r.ok?j.user:null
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
  await originalFetch('/api/koshop-seller/auth/logout',withCredentials({method:'POST'}))
  if(generation!==authGeneration)return
  replaceAuthenticatedUser(null,true)
  navigate('/login')
}
