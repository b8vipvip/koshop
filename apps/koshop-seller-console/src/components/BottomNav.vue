<template><nav class="bottom-nav"><button v-for="item in items" :class="{active:route.path===item.path || (item.path==='/messages' && route.path.startsWith('/messages/'))}" @click="navigate(item.path)"><span class="nav-icon"><component :is="item.icon"/><b v-if="item.path==='/messages'&&unread">{{unread>99?'99+':unread}}</b></span><small>{{item.label}}</small></button></nav></template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { House, MessageCircle, ClipboardList, Package, Wallet, Settings } from 'lucide-vue-next';
import { navigate, route } from '../router';

// null means the current operator is not authorized to see a count.
const unread = ref<number | null>(0);
const items: any[] = [['/', '首页', House], ['/messages', '消息', MessageCircle], ['/orders', '订单', ClipboardList], ['/products', '商品', Package], ['/finance', '财务', Wallet], ['/settings', '设置', Settings]]
  .map(([path, label, icon]) => ({ path, label, icon }));
let timer: number | undefined;
let request: AbortController | undefined;

async function load() {
  if (document.hidden || request) return;
  const current = new AbortController();
  request = current;
  try {
    const response = await fetch('/api/koshop-seller/messages/unread-count', { signal: current.signal });
    // Authorization failure remains authoritative even if its body is invalid.
    if (!current.signal.aborted && request === current && !document.hidden && (response.status === 401 || response.status === 403)) {
      unread.value = null;
      void response.body?.cancel().catch(() => {});
      return;
    }
    const result = await response.json();
    if (current.signal.aborted || request !== current || document.hidden) return;
    const count = result?.count;
    if (response.ok && result?.ok === true && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
      unread.value = count;
    }
  } catch {
    // Keep the last good count on failure.
  } finally {
    if (request === current) request = undefined;
  }
}

function stop() {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}
function cancelRequest() {
  const current = request;
  request = undefined;
  current?.abort();
}
function start() {
  stop();
  if (!document.hidden) timer = window.setInterval(load, 5000);
}
function visibility() {
  if (document.hidden) {
    stop();
    cancelRequest();
  } else {
    void load();
    start();
  }
}

onMounted(() => {
  void load();
  start();
  document.addEventListener('visibilitychange', visibility);
});
onBeforeUnmount(() => {
  stop();
  cancelRequest();
  document.removeEventListener('visibilitychange', visibility);
});
</script>
