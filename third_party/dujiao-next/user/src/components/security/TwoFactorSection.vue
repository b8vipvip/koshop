<template>
  <div class="theme-personal-card">
    <div class="mb-4 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
      <div>
        <h3 class="text-lg font-bold theme-text-primary">{{ t('personalCenter.security.twofa.title') }}</h3>
        <p class="mt-1 text-sm theme-text-muted">{{ t('personalCenter.security.twofa.subtitle') }}</p>
      </div>
      <span
        class="theme-badge px-3 py-1 text-xs font-semibold"
        :class="status?.enabled ? 'theme-badge-success' : 'theme-badge-neutral'"
      >
        {{ status?.enabled ? t('personalCenter.security.twofa.statusEnabled') : t('personalCenter.security.twofa.statusDisabled') }}
      </span>
    </div>

    <div v-if="alert" class="mb-4 rounded-xl border px-4 py-3 text-sm shadow-sm" :class="pageAlertClass(alert.level)">
      {{ alert.message }}
    </div>

    <!-- 已启用：显示状态、关闭、重新生成恢复码 -->
    <div v-if="status?.enabled" class="space-y-4">
      <div class="rounded-xl border theme-pill-neutral px-4 py-3 text-sm theme-text-muted">
        <div>{{ t('personalCenter.security.twofa.enabledAt', { date: formatDate(status.enabled_at) }) }}</div>
        <div class="mt-1">
          {{ t('personalCenter.security.twofa.recoveryRemaining', {
            remaining: status.recovery_codes_remaining,
            total: status.recovery_codes_total,
          }) }}
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <button
          type="button"
          class="inline-flex items-center justify-center rounded-xl border theme-btn-secondary px-4 py-3 text-sm font-semibold"
          :disabled="loading"
          @click="openRegenerate"
        >
          {{ t('personalCenter.security.twofa.regenerateAction') }}
        </button>
        <button
          type="button"
          class="inline-flex items-center justify-center rounded-xl border theme-btn-danger px-4 py-3 text-sm font-semibold"
          :disabled="loading"
          @click="openDisable"
        >
          {{ t('personalCenter.security.twofa.disableAction') }}
        </button>
      </div>

      <!-- Disable 表单 -->
      <div v-if="mode === 'disable'" class="space-y-3 rounded-xl border theme-pill-neutral px-4 py-4">
        <p class="text-sm theme-text-muted">{{ t('personalCenter.security.twofa.disableHint') }}</p>
        <div class="flex gap-2">
          <button
            type="button"
            class="text-xs"
            :class="disableMode === 'code' ? 'theme-text-accent font-bold' : 'theme-link-muted'"
            @click="disableMode = 'code'"
          >
            {{ t('personalCenter.security.twofa.useCode') }}
          </button>
          <span class="theme-text-muted text-xs">/</span>
          <button
            type="button"
            class="text-xs"
            :class="disableMode === 'recovery' ? 'theme-text-accent font-bold' : 'theme-link-muted'"
            @click="disableMode = 'recovery'"
          >
            {{ t('personalCenter.security.twofa.useRecovery') }}
          </button>
        </div>
        <input
          v-if="disableMode === 'code'"
          v-model="disableCode"
          inputmode="numeric"
          maxlength="6"
          class="w-full form-input-lg tracking-[0.4em] text-center"
          :placeholder="t('personalCenter.security.twofa.codePlaceholder')"
        />
        <input
          v-else
          v-model="disableRecovery"
          autocomplete="off"
          class="w-full form-input-lg"
          :placeholder="t('personalCenter.security.twofa.recoveryPlaceholder')"
        />
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            :disabled="loading"
            class="inline-flex items-center justify-center rounded-xl border theme-btn-danger px-4 py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            @click="submitDisable"
          >
            {{ loading ? t('personalCenter.security.twofa.disableSubmitting') : t('personalCenter.security.twofa.disableSubmit') }}
          </button>
          <button
            type="button"
            class="inline-flex items-center justify-center rounded-xl border theme-btn-secondary px-4 py-3 text-sm font-semibold"
            :disabled="loading"
            @click="resetMode"
          >
            {{ t('personalCenter.security.twofa.cancel') }}
          </button>
        </div>
      </div>

      <!-- Regenerate 表单 -->
      <div v-if="mode === 'regenerate'" class="space-y-3 rounded-xl border theme-pill-neutral px-4 py-4">
        <p class="text-sm theme-text-muted">{{ t('personalCenter.security.twofa.regenerateHint') }}</p>
        <input
          v-model="regenerateCode"
          inputmode="numeric"
          maxlength="6"
          class="w-full form-input-lg tracking-[0.4em] text-center"
          :placeholder="t('personalCenter.security.twofa.codePlaceholder')"
        />
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            :disabled="loading"
            class="inline-flex items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
            @click="submitRegenerate"
          >
            {{ loading ? t('personalCenter.security.twofa.regenerateSubmitting') : t('personalCenter.security.twofa.regenerateSubmit') }}
          </button>
          <button
            type="button"
            class="inline-flex items-center justify-center rounded-xl border theme-btn-secondary px-4 py-3 text-sm font-semibold"
            :disabled="loading"
            @click="resetMode"
          >
            {{ t('personalCenter.security.twofa.cancel') }}
          </button>
        </div>
      </div>
    </div>

    <!-- 未启用：显示绑定流程 -->
    <div v-else class="space-y-4">
      <p class="text-sm theme-text-muted">{{ t('personalCenter.security.twofa.notEnabledHint') }}</p>

      <div v-if="!setupResult">
        <button
          type="button"
          :disabled="loading"
          class="inline-flex items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
          @click="startSetup"
        >
          {{ loading ? t('personalCenter.security.twofa.startingSetup') : t('personalCenter.security.twofa.startSetup') }}
        </button>
      </div>

      <div v-else class="space-y-3 rounded-xl border theme-pill-neutral px-4 py-4">
        <p class="text-sm theme-text-muted">{{ t('personalCenter.security.twofa.setupStep1') }}</p>
        <img
          v-if="qrcodeDataUrl"
          :src="qrcodeDataUrl"
          alt="2FA QR"
          class="mx-auto w-48 h-48 rounded-lg border border-gray-200/80 bg-white p-2 dark:border-white/10"
        />
        <div class="rounded-lg border theme-pill-neutral px-3 py-2 text-center">
          <div class="text-xs theme-text-muted">{{ t('personalCenter.security.twofa.secret') }}</div>
          <div class="mt-1 font-mono text-sm break-all theme-text-primary">{{ setupResult.secret }}</div>
        </div>

        <p class="text-sm theme-text-muted">{{ t('personalCenter.security.twofa.setupStep2') }}</p>
        <input
          v-model="enableCode"
          inputmode="numeric"
          maxlength="6"
          class="w-full form-input-lg tracking-[0.4em] text-center"
          :placeholder="t('personalCenter.security.twofa.codePlaceholder')"
        />

        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            :disabled="loading"
            class="inline-flex items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60"
            @click="submitEnable"
          >
            {{ loading ? t('personalCenter.security.twofa.enableSubmitting') : t('personalCenter.security.twofa.enableSubmit') }}
          </button>
          <button
            type="button"
            class="inline-flex items-center justify-center rounded-xl border theme-btn-secondary px-4 py-3 text-sm font-semibold"
            :disabled="loading"
            @click="cancelSetup"
          >
            {{ t('personalCenter.security.twofa.cancel') }}
          </button>
        </div>
      </div>
    </div>

    <!-- 恢复码展示弹窗（启用成功 / 重新生成成功后） -->
    <div
      v-if="recoveryCodes.length > 0"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      @click.self="acknowledgeRecoveryCodes"
    >
      <div class="w-full max-w-md rounded-2xl theme-personal-card p-6">
        <h4 class="text-lg font-bold theme-text-primary">{{ t('personalCenter.security.twofa.recoveryTitle') }}</h4>
        <p class="mt-2 text-sm theme-text-muted">{{ t('personalCenter.security.twofa.recoveryWarning') }}</p>
        <div class="mt-4 grid grid-cols-2 gap-2">
          <code
            v-for="(c, idx) in recoveryCodes"
            :key="idx"
            class="rounded-lg border theme-pill-neutral px-3 py-2 text-center font-mono text-sm theme-text-primary"
          >{{ c }}</code>
        </div>
        <div class="mt-5 flex gap-2">
          <button
            type="button"
            class="inline-flex flex-1 items-center justify-center rounded-xl border theme-btn-secondary px-4 py-2 text-sm"
            @click="copyRecoveryCodes"
          >
            {{ copied ? t('personalCenter.security.twofa.copied') : t('personalCenter.security.twofa.copy') }}
          </button>
          <button
            type="button"
            class="inline-flex items-center justify-center rounded-xl theme-btn-primary px-4 py-2 text-sm font-bold"
            @click="acknowledgeRecoveryCodes"
          >
            {{ t('personalCenter.security.twofa.acknowledge') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import QRCode from 'qrcode'
import { userTotpAPI } from '../../api/auth'
import { useUserAuthStore } from '../../stores/userAuth'
import { pageAlertClass, type PageAlert } from '../../utils/alerts'

const { t } = useI18n()
const userAuthStore = useUserAuthStore()

interface TwoFactorStatus {
  enabled: boolean
  enabled_at?: string | null
  recovery_codes_remaining: number
  recovery_codes_total: number
}

interface SetupResult {
  secret: string
  otpauth_url: string
  expires_at: string
}

const status = ref<TwoFactorStatus | null>(null)
const setupResult = ref<SetupResult | null>(null)
const qrcodeDataUrl = ref('')
const enableCode = ref('')
const recoveryCodes = ref<string[]>([])
const copied = ref(false)
const loading = ref(false)
const alert = ref<PageAlert | null>(null)

const mode = ref<'idle' | 'disable' | 'regenerate'>('idle')
const disableMode = ref<'code' | 'recovery'>('code')
const disableCode = ref('')
const disableRecovery = ref('')
const regenerateCode = ref('')

// Secrets, QR payloads and one-time recovery codes belong to this exact
// account/view. The API response guard alone cannot fence QR/clipboard work
// or a response already resolved before the account changes.
let scopeEpoch = 0
let mounted = false
let disposed = false
let rotatingToken = false
let statusOwner: symbol | null = null
let mutationOwner: { id: symbol; kind: string } | null = null
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const captureScope = () => {
  const token = userAuthStore.token
  const epoch = scopeEpoch
  return () => !disposed && Boolean(token) && token === userAuthStore.token
    && token === localStorage.getItem('user_token') && epoch === scopeEpoch
}
const beginMutation = (kind: string) => {
  const scopeCurrent = captureScope()
  if (loading.value || !scopeCurrent()) return null
  const owner = { id: Symbol(), kind }
  mutationOwner = owner
  loading.value = true
  const current = () => scopeCurrent() && mutationOwner === owner
  return { current, finish: () => {
    if (current()) { mutationOwner = null; loading.value = false }
  } }
}
const clearMode = () => {
  mode.value = 'idle'
  disableMode.value = 'code'
  disableCode.value = ''
  disableRecovery.value = ''
  regenerateCode.value = ''
}
const clearPrivateState = () => {
  scopeEpoch++
  statusOwner = null
  mutationOwner = null
  status.value = null
  setupResult.value = null
  qrcodeDataUrl.value = ''
  enableCode.value = ''
  recoveryCodes.value = []
  copied.value = false
  if (copiedTimer !== null) clearTimeout(copiedTimer)
  copiedTimer = null
  loading.value = false
  alert.value = null
  clearMode()
}

const formatDate = (raw?: string | null) => {
  if (!raw) return '-'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

const refreshStatus = async () => {
  const current = captureScope()
  if (!current()) return
  const owner = Symbol()
  statusOwner = owner
  const isCurrent = () => current() && statusOwner === owner
  try {
    const res = await userTotpAPI.status()
    if (isCurrent()) status.value = res.data.data
  } catch (err: any) {
    if (isCurrent()) alert.value = { level: 'error', message: err?.message || t('personalCenter.security.twofa.loadFailed') }
  } finally {
    if (statusOwner === owner) statusOwner = null
  }
}

const startSetup = async () => {
  const operation = beginMutation('setup')
  if (!operation) return
  alert.value = null
  try {
    const res = await userTotpAPI.setup()
    if (!operation.current()) return
    const result: SetupResult = res.data.data
    if (!result || typeof result.secret !== 'string' || !result.secret || typeof result.otpauth_url !== 'string' || !result.otpauth_url) {
      throw new Error(t('personalCenter.security.twofa.setupFailed'))
    }
    const qr = await QRCode.toDataURL(result.otpauth_url, { width: 240, margin: 1 })
    if (!operation.current()) return
    setupResult.value = result
    qrcodeDataUrl.value = qr
    enableCode.value = ''
  } catch (err: any) {
    if (operation.current()) alert.value = { level: 'error', message: err?.message || t('personalCenter.security.twofa.setupFailed') }
  } finally {
    operation.finish()
  }
}

const cancelSetup = () => {
  if (loading.value && mutationOwner?.kind !== 'setup') return
  if (mutationOwner?.kind === 'setup') { mutationOwner = null; loading.value = false }
  setupResult.value = null
  qrcodeDataUrl.value = ''
  enableCode.value = ''
  alert.value = null
}

const submitEnable = async () => {
  alert.value = null
  const code = enableCode.value.trim()
  if (code === '') {
    alert.value = { level: 'warning', message: t('personalCenter.security.twofa.codeRequired') }
    return
  }
  let operation = beginMutation('enable')
  if (!operation) return
  try {
    const res = await userTotpAPI.enable({ code })
    if (!operation.current()) return
    const data = res.data.data || {}
    if (data.token !== undefined && data.token !== null && data.token !== '') {
      if (typeof data.token !== 'string' || /[\s\u0000-\u001f\u007f]/.test(data.token) || data.token === 'undefined' || data.token === 'null') {
        throw new Error(t('personalCenter.security.twofa.enableFailed'))
      }
      if (data.token !== userAuthStore.token) {
        // A verified enable response rotates this account's own token. Reset
        // the old scope synchronously, then publish codes only to the new one.
        rotatingToken = true
        try {
          localStorage.setItem('user_token', data.token)
          userAuthStore.token = data.token
        } finally { rotatingToken = false }
        operation = beginMutation('enable')
        if (!operation) return
      }
    }
    if (!operation.current()) return
    recoveryCodes.value = Array.isArray(data.recovery_codes) ? data.recovery_codes.filter((code: unknown) => typeof code === 'string') : []
    setupResult.value = null
    qrcodeDataUrl.value = ''
    enableCode.value = ''
    alert.value = { level: 'success', message: t('personalCenter.security.twofa.enableSuccess') }
    await refreshStatus()
  } catch (err: any) {
    if (operation?.current()) alert.value = { level: 'error', message: err?.message || t('personalCenter.security.twofa.enableFailed') }
  } finally {
    operation?.finish()
  }
}

const openDisable = () => {
  if (loading.value) return
  mode.value = 'disable'
  disableMode.value = 'code'
  disableCode.value = ''
  disableRecovery.value = ''
  alert.value = null
}

const openRegenerate = () => {
  if (loading.value) return
  mode.value = 'regenerate'
  regenerateCode.value = ''
  alert.value = null
}

const resetMode = () => {
  if (!loading.value) clearMode()
}

const submitDisable = async () => {
  alert.value = null
  const payload: { code?: string; recovery_code?: string } = {}
  if (disableMode.value === 'code') {
    const code = disableCode.value.trim()
    if (code === '') {
      alert.value = { level: 'warning', message: t('personalCenter.security.twofa.codeRequired') }
      return
    }
    payload.code = code
  } else {
    const rc = disableRecovery.value.trim()
    if (rc === '') {
      alert.value = { level: 'warning', message: t('personalCenter.security.twofa.recoveryRequired') }
      return
    }
    payload.recovery_code = rc
  }
  const operation = beginMutation('disable')
  if (!operation) return
  try {
    await userTotpAPI.disable(payload)
    if (!operation.current()) return
    alert.value = { level: 'success', message: t('personalCenter.security.twofa.disableSuccess') }
    clearMode()
    await refreshStatus()
  } catch (err: any) {
    if (operation.current()) alert.value = { level: 'error', message: err?.message || t('personalCenter.security.twofa.disableFailed') }
  } finally {
    operation.finish()
  }
}

const submitRegenerate = async () => {
  alert.value = null
  const code = regenerateCode.value.trim()
  if (code === '') {
    alert.value = { level: 'warning', message: t('personalCenter.security.twofa.codeRequired') }
    return
  }
  const operation = beginMutation('regenerate')
  if (!operation) return
  try {
    const res = await userTotpAPI.regenerateRecoveryCodes({ code })
    if (!operation.current()) return
    const codes = res.data.data?.recovery_codes
    recoveryCodes.value = Array.isArray(codes) ? codes.filter((code: unknown) => typeof code === 'string') : []
    clearMode()
    alert.value = { level: 'success', message: t('personalCenter.security.twofa.regenerateSuccess') }
    await refreshStatus()
  } catch (err: any) {
    if (operation.current()) alert.value = { level: 'error', message: err?.message || t('personalCenter.security.twofa.regenerateFailed') }
  } finally {
    operation.finish()
  }
}

const copyRecoveryCodes = async () => {
  const current = captureScope()
  if (!current() || recoveryCodes.value.length === 0) return
  const codes = recoveryCodes.value
  try {
    await navigator.clipboard.writeText(codes.join('\n'))
    if (!current() || recoveryCodes.value !== codes) return
    copied.value = true
    if (copiedTimer !== null) clearTimeout(copiedTimer)
    const timer = setTimeout(() => {
      if (copiedTimer !== timer) return
      if (current() && recoveryCodes.value === codes) copied.value = false
      copiedTimer = null
    }, 2000)
    copiedTimer = timer
  } catch (err) {
    /* ignore */
  }
}

const acknowledgeRecoveryCodes = () => {
  recoveryCodes.value = []
  copied.value = false
  if (copiedTimer !== null) clearTimeout(copiedTimer)
  copiedTimer = null
}

watch(() => userAuthStore.token, () => {
  clearPrivateState()
  if (mounted && !rotatingToken) void refreshStatus()
}, { flush: 'sync' })

onMounted(() => {
  mounted = true
  void refreshStatus()
})
onBeforeUnmount(() => {
  disposed = true
  mounted = false
  clearPrivateState()
})
</script>
