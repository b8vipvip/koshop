<template>
  <div class="quick-panel">
    <button v-for="item in actions" :key="item[0]" type="button" @click="$emit('action', item[1])">
      <component :is="item[2]" />
      <span>{{ item[0] }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { ClipboardCheck, Star, Image, Video } from 'lucide-vue-next'

defineEmits(['action'])

const actions = [
  ['订单卡片', '核对订单', ClipboardCheck],
  ['推荐商品', '推荐商品', Star],
  ['相册', '相册', Image],
  ['短视频', '短视频', Video],
] as const
</script>
