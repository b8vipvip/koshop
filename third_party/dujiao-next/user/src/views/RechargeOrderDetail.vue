<template>
  <div class="min-h-screen theme-page pt-24 pb-16">
    <div class="container mx-auto px-4">
      <div class="mb-8 flex items-center justify-between">
        <div>
          <h1 class="text-3xl font-black theme-text-primary mb-2">{{ t('rechargeOrder.title') }}</h1>
          <p class="theme-text-muted text-sm">{{ t('rechargeOrder.subtitle') }}</p>
        </div>
        <router-link to="/me/orders" class="theme-link-muted text-sm">{{ t('rechargeOrder.backList') }}</router-link>
      </div>

      <div v-if="loading" class="h-40 border theme-surface-muted rounded-2xl animate-pulse"></div>

      <div v-else-if="!recharge" class="theme-panel rounded-2xl p-12 text-center">
        <svg class="mx-auto h-12 w-12 theme-text-muted opacity-50 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
        </svg>
        <p class="theme-text-muted mb-4">{{ t('rechargeOrder.notFound') }}</p>
        <button @click="loadDetail()" class="inline-flex items-center gap-2 rounded-xl theme-btn-primary px-5 py-2.5 text-sm font-semibold">
          {{ t('errorBoundary.retry') }}
        </button>
      </div>

      <div v-else class="space-y-6">
        <!-- 头部信息 -->
        <div class="theme-panel rounded-2xl p-6">
          <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <div class="text-xs uppercase tracking-wider theme-text-muted">{{ t('personalCenter.wallet.rechargeNoLabel') }}</div>
              <div class="text-sm font-semibold theme-text-primary mt-1">{{ recharge.recharge_no }}</div>
              <div class="text-xs theme-text-muted mt-2">{{ t('rechargeOrder.createdAtLabel') }}：{{ formatDate(recharge.created_at) }}</div>
            </div>
            <div class="flex flex-col items-start md:items-end gap-2">
              <div class="text-xs uppercase tracking-wider theme-text-muted">{{ t('rechargeOrder.rechargeAmount') }}</div>
              <div class="text-lg font-bold theme-text-primary">{{ formatMoney(recharge.amount, recharge.currency) }}</div>
            </div>
            <div class="flex items-center gap-3">
              <span class="theme-badge px-3 py-1 text-xs font-medium" :class="rechargeStatusBadgeClass(recharge.status)">
                {{ rechargeStatusText(recharge.status) }}
              </span>
            </div>
          </div>
        </div>

        <!-- 金额明细 -->
        <div class="theme-panel rounded-2xl p-6">
          <h2 class="text-lg font-bold mb-4">{{ t('rechargeOrder.amountTitle') }}</h2>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-4 text-sm">
            <div class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('rechargeOrder.rechargeAmount') }}</div>
              <div class="theme-text-primary font-mono mt-1">{{ formatMoney(recharge.amount, recharge.currency) }}</div>
            </div>
            <div class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('payment.feeRateLabel') }}</div>
              <div class="theme-text-primary font-mono mt-1">{{ feeRateDisplay }}</div>
            </div>
            <div class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('payment.feeAmountLabel') }}</div>
              <div class="theme-text-primary font-mono mt-1">{{ formatMoney(recharge.fee_amount, recharge.currency) }}</div>
            </div>
            <div class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('personalCenter.wallet.payAmountLabel') }}</div>
              <div class="theme-text-primary font-mono mt-1 font-bold">{{ formatMoney(recharge.payable_amount, recharge.currency) }}</div>
            </div>
          </div>
        </div>

        <!-- 时间信息 -->
        <div class="theme-panel rounded-2xl p-6">
          <h2 class="text-lg font-bold mb-4">{{ t('rechargeOrder.timeTitle') }}</h2>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            <div class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('rechargeOrder.createdAtLabel') }}</div>
              <div class="theme-text-primary font-mono mt-1">{{ formatDate(recharge.created_at) }}</div>
            </div>
            <div v-if="recharge.paid_at" class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('rechargeOrder.paidAtLabel') }}</div>
              <div class="theme-text-primary font-mono mt-1">{{ formatDate(recharge.paid_at) }}</div>
            </div>
            <div v-if="payment?.expires_at" class="theme-surface-soft border rounded-xl p-4">
              <div class="text-xs theme-text-muted">{{ t('payment.expiresAt') }}</div>
              <div class="theme-text-primary font-mono mt-1">{{ formatDate(payment.expires_at) }}</div>
            </div>
          </div>
        </div>

        <!-- 备注 -->
        <div v-if="recharge.remark" class="theme-panel rounded-2xl p-6">
          <h2 class="text-lg font-bold mb-2">{{ t('rechargeOrder.remarkLabel') }}</h2>
          <p class="text-sm theme-text-muted">{{ recharge.remark }}</p>
        </div>

        <!-- 支付区域（仅待支付状态） -->
        <div v-if="isPending" class="theme-panel rounded-2xl p-6">
          <h2 class="text-lg font-bold mb-4">{{ t('rechargeOrder.paymentTitle') }}</h2>
          <div v-if="isPending" class="mb-3 text-xs theme-text-muted">
            {{ t('personalCenter.wallet.pendingHint') }}
          </div>
          <div class="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div v-if="showQRCode" class="rounded-xl border theme-surface-soft p-4">
              <div class="mb-3 text-sm font-semibold theme-text-primary">{{ t('payment.qrTitle') }}</div>
              <div class="flex items-center justify-center">
                <img :src="qrImageUrl" alt="Recharge QR" class="h-52 w-52 object-contain" />
              </div>
              <div v-if="qrUsingPayLinkFallback" class="mt-3 text-xs theme-text-muted">
                {{ t('payment.qrFallbackHint') }}
              </div>
            </div>
            <div class="rounded-xl border theme-surface-soft p-4">
              <div class="mt-4 flex flex-wrap items-center gap-3">
                <button
                  v-if="payLink"
                  type="button"
                  @click="handleOpenPayLink"
                  class="inline-flex items-center rounded-lg border theme-btn-secondary px-3 py-1.5 text-xs font-semibold"
                >
                  {{ t('payment.openPayLink') }}
                </button>
                <button
                  type="button"
                  class="inline-flex items-center rounded-lg border theme-btn-secondary px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                  :disabled="checkingPayment"
                  @click="checkPayment"
                >
                  {{ checkingPayment ? t('personalCenter.wallet.checkingPayStatus') : t('personalCenter.wallet.checkPayStatus') }}
                </button>
              </div>
              <div v-if="payLink" class="mt-3 text-xs theme-text-muted break-all">
                {{ t('payment.payLinkLabel') }}：{{ payLink }}
              </div>
              <div v-if="showTelegramPayHint" class="mt-3 text-xs theme-text-muted">
                {{ t('payment.telegramExternalHint') }}
              </div>
            </div>
          </div>
        </div>

        <!-- 支付成功提示 -->
        <div v-if="recharge.status === 'success'" class="theme-panel rounded-2xl p-6 border-l-4 border-green-500">
          <p class="text-sm font-semibold theme-text-primary">{{ t('personalCenter.wallet.rechargeSuccess') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { walletAPI } from '../api/wallet'
import { useTelegramMiniAppStore } from '../stores/telegramMiniApp'
import { useUserAuthStore } from '../stores/userAuth'
import { safePaymentNavigationURL } from '../utils/paymentNavigation.mjs'
import { basisPointsToPercent, rateToBasisPoints } from '../utils/money'
import QRCode from 'qrcode'

const { t } = useI18n()
const route = useRoute()
const telegramMiniAppStore = useTelegramMiniAppStore()
const userAuthStore = useUserAuthStore()

const loading = ref(true)
const checkingPayment = ref(false)
const recharge = ref<any>(null)
const payment = ref<any>(null)
const pollTimer = ref<number | null>(null)
const qrImageUrl = ref('')
const qrRenderVersion = ref(0)

const rechargeNo = computed(() => String(route.params.recharge_no || '').trim())

let rechargeEpoch = 0
let rechargeDisposed = false
let readOwner: symbol | null = null
let verifiedScope: (() => boolean) | null = null
const captureRechargeView = () => {
  const requested = rechargeNo.value
  const token = userAuthStore.token
  const epoch = rechargeEpoch
  return () => !rechargeDisposed && !!requested && requested === rechargeNo.value && epoch === rechargeEpoch
    && !!token && token === userAuthStore.token && token === localStorage.getItem('user_token')
}
const verifiedRecharge = () => verifiedScope?.() === true && recharge.value?.recharge_no === rechargeNo.value
const resetRechargeView = () => {
  rechargeEpoch++
  readOwner = null
  verifiedScope = null
  stopPolling()
  recharge.value = null
  payment.value = null
  qrRenderVersion.value++
  qrImageUrl.value = ''
  loading.value = false
}

const isPending = computed(() => {
  const status = String(recharge.value?.status || '').toLowerCase()
  return status === 'pending' || status === 'initiated'
})

const payLink = computed(() => String(payment.value?.pay_url || '').trim())
const interactionMode = computed(() => String(payment.value?.interaction_mode || '').toLowerCase())
const isTelegramMiniApp = computed(() => telegramMiniAppStore.isMiniApp && telegramMiniAppStore.isReady)
const showTelegramPayHint = computed(() => isTelegramMiniApp.value && Boolean(payLink.value))

const qrCodeContent = computed(() => String(payment.value?.qr_code || '').trim())
const qrFallbackContent = computed(() => {
  if (interactionMode.value === 'redirect') return ''
  if (qrCodeContent.value) return ''
  return payLink.value
})
const qrDisplayContent = computed(() => qrCodeContent.value || qrFallbackContent.value)
const qrUsingPayLinkFallback = computed(() => Boolean(!qrCodeContent.value && qrFallbackContent.value))
const showQRCode = computed(() => interactionMode.value !== 'redirect' && Boolean(qrImageUrl.value))

const feeRateDisplay = computed(() => {
  const rate = rateToBasisPoints(recharge.value?.fee_rate ?? payment.value?.fee_rate)
  if (rate === null) return '0.00%'
  return `${basisPointsToPercent(rate)}%`
})

const rechargeStatusText = (status?: string) => {
  const normalized = String(status || '').toLowerCase()
  const key = `personalCenter.wallet.rechargeStatus.${normalized}`
  const translated = t(key)
  if (translated === key) return normalized || '-'
  return translated
}

const rechargeStatusBadgeClass = (status?: string) => {
  const normalized = String(status || '').toLowerCase()
  if (normalized === 'success') return 'theme-badge-success'
  if (normalized === 'failed' || normalized === 'expired') return 'theme-badge-danger'
  return 'theme-badge-warning'
}

const formatMoney = (amount?: string, currency?: string) => {
  if (amount === null || amount === undefined || amount === '') return '-'
  if (currency === null || currency === undefined || currency === '') return String(amount)
  return `${amount} ${currency}`
}

const formatDate = (raw?: string) => {
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

const readDetail = async (initial = false, silent = false) => {
  const scope = captureRechargeView()
  if (!scope()) { if (initial) loading.value = false; return false }
  const requested = rechargeNo.value
  const owner = Symbol()
  readOwner = owner
  const current = () => scope() && readOwner === owner
  if (initial) loading.value = true
  try {
    const response = await walletAPI.rechargeDetail(requested)
    if (!current()) return false
    const payload = response.data.data
    if (!payload?.recharge || payload.recharge.recharge_no !== requested) throw new Error('Unexpected recharge receipt')
    const paymentData = payload.payment || (payload.payment_id != null ? {
      id: payload.payment_id, provider_type: payload.provider_type, channel_type: payload.channel_type,
      interaction_mode: payload.interaction_mode, pay_url: payload.pay_url, qr_code: payload.qr_code,
      expires_at: payload.expires_at, status: payload.status,
    } : null)
    verifiedScope = scope
    recharge.value = payload.recharge
    payment.value = paymentData
    if (isPending.value) startPolling()
    else stopPolling()
    return true
  } catch {
    if (!current()) return false
    if (initial) { verifiedScope = null; recharge.value = null; payment.value = null }
    if (!silent && !initial) console.error('Failed to refresh recharge status')
    return false
  } finally {
    if (current()) { readOwner = null; if (initial || loading.value) loading.value = false }
  }
}
const loadDetail = () => readDetail(true)
const refreshStatus = (silent = false) => readDetail(false, silent)

const checkPayment = async () => {
  const current = captureRechargeView()
  if (!current() || !verifiedRecharge() || !isPending.value || checkingPayment.value) return
  const raw = payment.value?.id ?? payment.value?.payment_id
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw))) return
  const paymentID = Number(raw)
  if (!Number.isSafeInteger(paymentID) || paymentID <= 0) return
  checkingPayment.value = true
  try {
    await walletAPI.captureRechargePayment(paymentID)
    // Read the exact recharge again; never apply a partial capture receipt
    // to whichever route happens to be selected after the request.
    if (current() && verifiedRecharge()) await refreshStatus(true)
  } catch {
    if (current()) console.error('Failed to check payment')
  } finally {
    checkingPayment.value = false
  }
}

const startPolling = () => {
  const current = captureRechargeView()
  if (!current() || !verifiedRecharge() || !isPending.value || pollTimer.value) return
  pollTimer.value = window.setInterval(() => {
    if (current() && verifiedRecharge()) void refreshStatus(true)
  }, 5000)
}

const stopPolling = () => {
  if (pollTimer.value !== null) {
    clearInterval(pollTimer.value)
    pollTimer.value = null
  }
}

const openPayLink = (automatic = false) => {
  if (!captureRechargeView()() || !verifiedRecharge() || !isPending.value) return
  const target = safePaymentNavigationURL(payLink.value, automatic)
  if (!target) return
  if (isTelegramMiniApp.value && /^https?:/i.test(target)) {
    try {
      if (window.Telegram?.WebApp?.openLink) { window.Telegram.WebApp.openLink(target); return }
    } catch { /* fall back to a normal browser window */ }
  }
  window.open(target, '_blank', 'noopener,noreferrer')
}
const handleOpenPayLink = () => openPayLink(false)

const renderQRCodeImage = async () => {
  const current = captureRechargeView()
  const qr = qrDisplayContent.value
  const currentVersion = qrRenderVersion.value + 1
  qrRenderVersion.value = currentVersion
  if (!current() || !verifiedRecharge() || !qr) {
    qrImageUrl.value = ''
    return
  }
  if (qr.startsWith('data:image/')) {
    qrImageUrl.value = qr
    return
  }
  const isImageURL = /^https?:\/\/.+\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(qr)
  if (isImageURL) {
    qrImageUrl.value = qr
    return
  }
  try {
    const dataURL = await QRCode.toDataURL(qr, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
    })
    if (!current() || currentVersion !== qrRenderVersion.value) return
    qrImageUrl.value = dataURL
  } catch {
    if (!current() || currentVersion !== qrRenderVersion.value) return
    qrImageUrl.value = ''
  }
}

watch(() => qrDisplayContent.value, () => { void renderQRCodeImage() }, { immediate: true })

const loadAndPresent = async () => {
  const current = captureRechargeView()
  if (await loadDetail() && current() && verifiedRecharge() && isPending.value && interactionMode.value === 'redirect') {
    openPayLink(true)
  }
}
watch(() => [rechargeNo.value, userAuthStore.token] as const, () => {
  resetRechargeView()
  void loadAndPresent()
}, { flush: 'sync' })
onMounted(loadAndPresent)
onUnmounted(() => {
  rechargeDisposed = true
  resetRechargeView()
})
</script>
