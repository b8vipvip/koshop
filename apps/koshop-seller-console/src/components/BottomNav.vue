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
let consecutiveUnavailable = 0;
let retryNotBefore = 0;

function recordUnavailable() {
  // One transient failure keeps the existing next-tick retry. Repeated
  // upstream outages back off without changing successful polling cadence.
  // Monotonic time prevents a wall-clock correction extending the cooldown.
  consecutiveUnavailable = Math.min(4, consecutiveUnavailable + 1);
  if (consecutiveUnavailable >= 2) {
    retryNotBefore = performance.now() + Math.min(30000, 10000 * 2 ** (consecutiveUnavailable - 2));
  }
}
function resetUnavailable() {
  consecutiveUnavailable = 0;
  retryNotBefore = 0;
}

async function load() {
  if (document.hidden || request || performance.now() < retryNotBefore) return;
  const current = new AbortController();
  request = current;
  const isCurrent = () => !current.signal.aborted && request === current && !document.hidden;
  let onAbort: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException('Unread request cancelled', 'AbortError'));
    current.signal.addEventListener('abort', onAbort, { once: true });
  });
  // The 5-second cadence stays unchanged. A stalled request or response
  // body must release the single-flight slot instead of hiding future counts.
  let timedOut = false;
  const deadline = window.setTimeout(() => { timedOut = true; current.abort(); }, 10000);
  try {
    const work = (async () => {
      const response = await fetch('/api/koshop-seller/messages/unread-count', { signal: current.signal });
      if (!isCurrent() || !response.ok) {
        // Do not parse irrelevant error bodies. The response status alone
        // distinguishes a confirmed denial from temporary unavailability.
        void response.body?.cancel().catch(() => {});
        return { response, result: null };
      }
      return { response, result: await response.json() };
    })();
    const { response, result } = await Promise.race([work, interrupted]);
    if (!isCurrent()) return;
    if (response.status === 401 || response.status === 403) {
      resetUnavailable();
      unread.value = null;
      return;
    }
    const count = result?.count;
    if (response.ok && result?.ok === true && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
      resetUnavailable();
      unread.value = count;
    } else if (response.status === 429 || response.status >= 500) {
      recordUnavailable();
    }
  } catch {
    // Keep the last good count on temporary failure or timeout. An obsolete
    // visibility/unmount cancellation must not rate-limit a newer request.
    if (request === current && !document.hidden && (timedOut || !current.signal.aborted)) {
      recordUnavailable();
    }
  } finally {
    clearTimeout(deadline);
    current.signal.removeEventListener('abort', onAbort!);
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
