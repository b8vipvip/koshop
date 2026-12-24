<template>
  <main class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <div class="logo">K</div>
      <h1>Koshop 卖家中心</h1>
      <p>使用 Dujiao Admin 账号登录</p>
      <label>用户名<input v-model.trim="username" :disabled="loading" autocomplete="username" autofocus></label>
      <label>密码<input v-model="password" :disabled="loading" type="password" autocomplete="current-password"></label>
      <p v-if="message" class="login-error">{{message}}</p>
      <button :disabled="loading">{{loading?'登录中...':'登录'}}</button>
    </form>
  </main>
</template>

<script setup lang="ts">
import {ref} from 'vue'
import {authMessage,captureSellerLoginAttempt,confirmSellerLogin} from '../auth'

const username=ref('')
const password=ref('')
const loading=ref(false)
const message=ref(authMessage.value)

async function submit(){
  if(loading.value)return
  message.value=''
  if(!username.value||!password.value){
    message.value='请输入用户名和密码'
    return
  }

  loading.value=true
  const attemptedUsername=username.value
  const isCurrent=captureSellerLoginAttempt()
  try{
    const r=await fetch('/api/koshop-seller/auth/login',{
      method:'POST',
      credentials:'include',
      redirect:'error',
      signal:AbortSignal.timeout(20000),
      headers:{'content-type':'application/json'},
      body:JSON.stringify({username:attemptedUsername,password:password.value})
    })
    const j=await r.json()
    if(!r.ok||j?.ok!==true)throw Error(typeof j?.message==='string'?j.message:'登录失败')
    if(j.user?.username!==attemptedUsername)throw Error('登录返回账户不匹配，请重试')
    if(!await confirmSellerLogin(j.user,j.sessionBinding,isCurrent))throw Error('登录状态验证失败，请重试')
    authMessage.value=''
    password.value=''
  }catch(e:any){
    message.value=e.message||'登录失败'
  }finally{
    loading.value=false
  }
}
</script>
