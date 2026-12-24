<template>
  <div class="conversations">
    <article
      v-for="c in items"
      :key="c.id"
      class="conversation-row"
      :class="{ active: String(c.id) === String(activeId) }"
    >
      <button class="conversation-main" @click="open(c)">
        <img v-if="c.avatar" :src="c.avatar" class="avatar" alt="" />
        <div v-else class="avatar">{{(c.buyerName||'访').slice(0,1)}}</div>
        <div class="conversation-copy">
          <div class="conversation-title">
            <strong>{{c.buyerName}}</strong>
            <span v-if="c.isOnline" class="online-dot" title="在线"></span>
            <span v-if="c.hasOrders" class="context-tag">有订单</span>
            <span v-if="c.hasProduct" class="context-tag">商品咨询</span>
          </div>
          <p :class="{unread:c.unread}">{{c.lastMessage||'暂无消息'}}</p>
        </div>
        <div class="conversation-meta">
          <time>{{c.lastMessageAt}}</time>
          <b v-if="c.unreadCount">{{c.unreadCount}}</b>
        </div>
      </button>
      <div v-if="!readOnly" class="conversation-actions">
        <button type="button" :aria-label="(c.isStarred?'取消星标':'添加星标') + '：' + (String(c.buyerName ?? '').trim() || '访客')" :title="c.isStarred?'取消星标':'添加星标'" :disabled="flagPending?.[`${c.id}:star`] === true" :aria-busy="flagPending?.[`${c.id}:star`] === true" @click.stop="$emit('toggle-star',c)">
          <Star :fill="c.isStarred?'currentColor':'none'" :class="{marked:c.isStarred}"/>
        </button>
        <button type="button" :aria-label="(c.isPinned?'取消置顶':'置顶会话') + '：' + (String(c.buyerName ?? '').trim() || '访客')" :title="c.isPinned?'取消置顶':'置顶会话'" :disabled="flagPending?.[`${c.id}:pin`] === true" :aria-busy="flagPending?.[`${c.id}:pin`] === true" @click.stop="$emit('toggle-pin',c)">
          <Pin :fill="c.isPinned?'currentColor':'none'" :class="{marked:c.isPinned}"/>
        </button>
      </div>
    </article>
    <div v-if="!items.length" class="empty">没有匹配的会话</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { navigate } from '../router'
import { Pin, Star } from 'lucide-vue-next'

const props = defineProps<{ items: any[]; activeId?: string | number; readOnly?: boolean; flagPending?: Record<string,boolean> }>()
const readOnly = computed(() => Boolean(props.readOnly))
defineEmits<{
  (event: 'toggle-star', chat: any): void
  (event: 'toggle-pin', chat: any): void
}>()

function open(chat: any) {
  navigate(props.readOnly ? `/messages/${chat.id}/history` : `/messages/${chat.id}`)
}
</script>
