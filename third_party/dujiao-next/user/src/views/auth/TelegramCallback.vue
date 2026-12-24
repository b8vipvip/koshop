<template>
  <div class="min-h-[50vh] flex items-center justify-center px-6 py-12 text-center">
    <div v-if="loading" class="text-sm theme-text-muted">{{ t('auth.telegramCallback.processing') }}</div>
    <div v-else-if="errMsg" class="space-y-3">
      <p class="text-sm text-red-500">{{ errMsg }}</p>
      <RouterLink to="/auth/login" class="text-sm underline theme-link-muted">{{ t('auth.telegramCallback.backToLogin') }}</RouterLink>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useUserAuthStore } from '../../stores/userAuth'
import { userProfileAPI } from '../../api'
import { consumeTelegramOidcIntent } from '../../utils/telegramOidcIntent.mjs'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const userAuthStore = useUserAuthStore()
const loading = ref(true)
const errMsg = ref('')
let disposed = false
let loginDispatched = false
let handedOff = false
onBeforeUnmount(() => {
  disposed = true
  if (loginDispatched && !handedOff) userAuthStore.clearChallenge()
})

onMounted(async () => {
  const code = typeof route.query.code === 'string' ? route.query.code : ''
  const state = typeof route.query.state === 'string' ? route.query.state : ''
  const oauthErr = route.query.error
  const account = userAuthStore.token ? String(userAuthStore.user?.id || '') : ''
  const pending = consumeTelegramOidcIntent(sessionStorage, state, account)
  const savedRedirect = pending?.redirect || ''
  const token = userAuthStore.token
  const tokenAtDispatch = localStorage.getItem('user_token')
  const queryCurrent = () => !disposed && route.query.code === code && route.query.state === state
  const bindCurrent = () => queryCurrent() && !!token && token === userAuthStore.token && token === localStorage.getItem('user_token')
    && account === String(userAuthStore.user?.id || '')

  if (oauthErr || !code || !state || !pending) {
    errMsg.value = t('auth.telegramCallback.failed')
    loading.value = false
    return
  }

  try {
    if (pending.kind === 'bind') {
      if (!bindCurrent()) throw new Error(t('auth.telegramCallback.failed'))
      await userProfileAPI.telegramOidcBindCallback({ code, state })
      if (!bindCurrent()) return
      await router.replace({ path: '/me/security', query: { tgBound: '1' } })
      return
    }
    if (token || tokenAtDispatch || !queryCurrent()) throw new Error(t('auth.telegramCallback.failed'))
    loginDispatched = true
    const result = await userAuthStore.telegramOidcLogin({ code, state })
    if (!queryCurrent()) return
    if (result?.requiresTotp) {
      const query: Record<string, string> = { tg2fa: '1' }
      if (savedRedirect) {
        query.redirect = savedRedirect
      }
      if (!userAuthStore.challengeToken) return
      handedOff = true
      await router.replace({ path: '/auth/login', query })
      return
    }
    if (!userAuthStore.token || userAuthStore.token !== localStorage.getItem('user_token')) return
    handedOff = true
    await router.replace(savedRedirect || '/me/orders')
  } catch (err: any) {
    if (!queryCurrent() || err?.code === 'STALE_AUTH_INTENT') return
    errMsg.value = err?.message || t('auth.telegramCallback.failed')
    loading.value = false
  }
})
</script>
