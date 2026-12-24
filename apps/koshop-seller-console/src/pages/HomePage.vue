<template><div class="page home"><section class="shop"><div class="logo">K</div><div><h1>Koshop 卖家中心</h1><p>Dujiao-Next 实时经营概览</p></div></section><p v-if="error" class="error">{{error}} <button @click="load">重试</button></p><p v-else-if="loading && !hasData" class="empty">加载中…</p><section v-if="hasData" class="core"><article><span>今日支付金额</span><b>{{formatMetric(d.todayPaidAmount,true)}}</b></article><article><span>今日订单</span><b>{{formatMetric(d.todayOrders)}}</b></article><article><span>低库存</span><b>{{formatMetric(d.lowStock)}}</b></article></section><section v-if="hasData" class="todos"><button v-for="x in [['待付款',d.pendingPayment],['待发货',d.pendingDelivery],['待售后',d.afterSale],['访客',d.todayVisitors]]"><b>{{formatMetric(x[1])}}</b><span>{{x[0]}}</span></button></section><section class="card"><h2>快捷入口</h2><div class="entry"><button v-for="x in entries" @click="navigate(x[1])"><component :is="x[2]"/>{{x[0]}}</button></div></section></div></template><script setup lang="ts">import{onMounted,onBeforeUnmount,ref}from'vue';import{Package,ClipboardList,Wallet,MessageCircle,Settings}from'lucide-vue-next';import{navigate}from'../router';const d=ref<any>({}),error=ref(''),loading=ref(true),hasData=ref(false),entries:any[]=[['商品','/products',Package],['订单','/orders',ClipboardList],['财务','/finance',Wallet],['消息','/messages',MessageCircle],['设置','/settings',Settings]];function formatMetric(value:any,currency=false){
  if(typeof value!=='number'||!Number.isFinite(value))return '—'
  if(currency)return '¥'+value.toFixed(2)
  return value
}
let activeLoad:AbortController|undefined
function cancelLoad(){
  const old=activeLoad
  activeLoad=undefined
  old?.abort()
}
async function load() {
  cancelLoad()
  const request=new AbortController()
  activeLoad=request
  loading.value = true
  error.value = ''
  try {
    const r = await fetch('/api/koshop-seller/dashboard',{signal:request.signal})
    const j = await r.json()
    if(activeLoad!==request)return
    if (!r.ok || j?.ok!==true || !j.data || typeof j.data!=='object' || Array.isArray(j.data)) {
      throw Error(typeof j?.message==='string'&&j.message?j.message:'经营概览响应无效')
    }
    d.value = j.data
    hasData.value = true
  } catch (e: any) {
    if(activeLoad===request)error.value = e.message || 'Dujiao Admin 接口暂不可用'
  } finally {
    if(activeLoad===request){activeLoad=undefined;loading.value=false}
  }
}
onBeforeUnmount(cancelLoad)
onMounted(load)</script>
