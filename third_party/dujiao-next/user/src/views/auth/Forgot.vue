<template>
  <div class="relative flex min-h-screen items-center justify-center theme-page theme-auth-page px-4 py-16 sm:px-6">
    <div class="relative z-10 w-full max-w-lg">
      <div class="mb-4 flex items-center justify-between px-1">
        <router-link
          to="/"
          class="theme-nav-link rounded-full gap-1"
        >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          {{ t('auth.login.backHome') }}
        </router-link>
        <span class="rounded-full border theme-pill-neutral px-3 py-1 text-xs font-semibold">
          {{ t('auth.forgot.title') }}
        </span>
      </div>

      <div class="theme-auth-card">
        <div class="mb-8 text-center">
          <p class="text-xs font-semibold uppercase tracking-[0.22em] theme-text-accent">{{ brandSiteName }}</p>
          <h1 class="mt-3 text-3xl font-black theme-text-primary">{{ t('auth.forgot.title') }}</h1>
          <p class="mt-2 text-sm theme-text-muted">{{ t('auth.forgot.subtitle') }}</p>
        </div>

        <div v-if="!emailVerificationEnabled" class="rounded-xl border theme-alert-danger px-4 py-4 text-center">
          <p class="text-sm font-medium">{{ t('auth.forgot.disabled') }}</p>
          <router-link to="/auth/login" class="mt-3 inline-block theme-link-muted text-sm">
            {{ t('auth.forgot.backLogin') }}
          </router-link>
        </div>

        <form v-else class="theme-auth-form" @submit.prevent="handleReset">
          <div>
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
              {{ t('auth.forgot.emailLabel') }}
            </label>
            <input
              v-model="email"
              type="email"
              required
              class="w-full form-input-lg"
              :placeholder="t('auth.forgot.emailPlaceholder')"
            />
          </div>

          <div v-if="sendCodeCaptchaEnabled">
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
              {{ t('auth.common.captchaLabel') }}
            </label>
            <ImageCaptcha
              v-if="captchaProvider === 'image'"
              ref="imageCaptchaRef"
              v-model="captchaPayload"
              :disabled="sending || countdown > 0"
              @config-stale="handleCaptchaConfigStale"
            />
            <TurnstileCaptcha
              v-else-if="captchaProvider === 'turnstile'"
              ref="turnstileRef"
              v-model="turnstileToken"
              :site-key="turnstileSiteKey"
            />
          </div>

          <div>
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
              {{ t('auth.forgot.codeLabel') }}
            </label>
            <div class="flex flex-col gap-2 sm:flex-row">
              <input
                v-model="code"
                type="text"
                required
                class="min-w-0 flex-1 form-input-lg"
                :placeholder="t('auth.forgot.codePlaceholder')"
              />
              <button
                type="button"
                @click="handleSendCode"
                :disabled="sending || countdown > 0"
                class="whitespace-nowrap rounded-xl border theme-btn-secondary px-4 py-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
              >
                {{ countdown > 0 ? t('auth.common.countdown', { seconds: countdown }) : t('auth.common.sendCode') }}
              </button>
            </div>
          </div>

          <div>
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
              </svg>
              {{ t('auth.forgot.newPasswordLabel') }}
            </label>
            <input
              v-model="newPassword"
              type="password"
              required
              class="w-full form-input-lg"
              :placeholder="t('auth.forgot.newPasswordPlaceholder')"
            />
          </div>

          <div
            v-if="error"
            class="rounded-xl border theme-alert-danger px-4 py-3 text-center text-sm"
          >
            {{ error }}
          </div>

          <button
            type="submit"
            :disabled="userAuthStore.loading || submitting"
            class="inline-flex w-full items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg v-if="!userAuthStore.loading" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            {{ userAuthStore.loading ? t('auth.forgot.submitting') : t('auth.forgot.submit') }}
          </button>
        </form>
      </div>

      <div class="mt-4 text-center">
        <router-link
          to="/auth/login"
          class="theme-link-muted text-sm"
        >
          {{ t('auth.forgot.backLogin') }}
        </router-link>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useUserAuthStore } from '../../stores/userAuth'
import { useI18n } from 'vue-i18n'
import { useAppStore } from '../../stores/app'
import type { CaptchaPayload } from '../../api'
import ImageCaptcha from '../../components/captcha/ImageCaptcha.vue'
import TurnstileCaptcha from '../../components/captcha/TurnstileCaptcha.vue'

const router = useRouter()
const userAuthStore = useUserAuthStore()
const appStore = useAppStore()
const { t } = useI18n()

const brandSiteName = computed(() => {
  const siteName = String(appStore.config?.brand?.site_name || '').trim()
  return siteName !== '' ? siteName : 'Dujiao-Next'
})

const emailVerificationEnabled = computed(() => appStore.config?.email_verification_enabled !== false)

const email = ref('')
const code = ref('')
const newPassword = ref('')
const error = ref('')
const sending = ref(false)
const countdown = ref(0)
const captchaPayload = ref<CaptchaPayload>({})
const turnstileToken = ref('')
const imageCaptchaRef = ref<InstanceType<typeof ImageCaptcha> | null>(null)
const turnstileRef = ref<InstanceType<typeof TurnstileCaptcha> | null>(null)
let timer: number | undefined
let disposed = false
let mounted = false
let emailEpoch = 0
let formEpoch = 0
const submitting = ref(false)
const captureView = () => {
  const token = userAuthStore.token
  const storage = localStorage.getItem('user_token')
  return () => mounted && !disposed && token === userAuthStore.token && storage === localStorage.getItem('user_token')
}

const captchaConfig = computed(() => appStore.config?.captcha || null)
const captchaProvider = computed(() => String(captchaConfig.value?.provider || 'none'))
const sendCodeCaptchaEnabled = computed(() => !!captchaConfig.value?.scenes?.reset_send_code && captchaProvider.value !== 'none')
const turnstileSiteKey = computed(() => String(captchaConfig.value?.turnstile?.site_key || ''))

watch(email, () => { emailEpoch++; code.value = '' }, { flush: 'sync' })
watch(() => [email.value, newPassword.value, code.value], () => { formEpoch++ }, { flush: 'sync' })

const stopCountdown = () => {
  if (timer !== undefined) window.clearInterval(timer)
  timer = undefined
}
const startCountdown = () => {
  if (!mounted || disposed) return
  stopCountdown()
  countdown.value = 60
  timer = window.setInterval(() => {
    if (disposed) { stopCountdown(); return }
    countdown.value = Math.max(0, countdown.value - 1)
    if (countdown.value === 0) stopCountdown()
  }, 1000)
}

const getCaptchaPayload = (): CaptchaPayload | undefined => {
  if (!sendCodeCaptchaEnabled.value) return undefined
  if (captchaProvider.value === 'image') {
    return {
      captcha_id: captchaPayload.value.captcha_id || '',
      captcha_code: captchaPayload.value.captcha_code || '',
    }
  }
  if (captchaProvider.value === 'turnstile') {
    return {
      turnstile_token: turnstileToken.value,
    }
  }
  return undefined
}

const handleCaptchaConfigStale = async () => {
  const current = captureView()
  if (!current()) return
  const epoch = emailEpoch
  const payload = JSON.stringify(captchaPayload.value)
  const token = turnstileToken.value
  await appStore.loadConfig(true)
  if (!current() || epoch !== emailEpoch || payload !== JSON.stringify(captchaPayload.value) || token !== turnstileToken.value) return
  captchaPayload.value = {}
  turnstileToken.value = ''
}

const performSendCode = async () => {
  const current = captureView()
  if (!current() || sending.value || submitting.value || countdown.value > 0) return
  error.value = ''
  const currentEmail = email.value
  if (!currentEmail) {
    error.value = t('auth.forgot.errors.emailRequired')
    return
  }
  if (countdown.value > 0) return

  if (sendCodeCaptchaEnabled.value && captchaProvider.value === 'image') {
    if (!captchaPayload.value.captcha_id || !captchaPayload.value.captcha_code) {
      error.value = t('auth.common.captchaRequired')
      return
    }
  }
  if (sendCodeCaptchaEnabled.value && captchaProvider.value === 'turnstile') {
    if (!turnstileToken.value) {
      error.value = t('auth.common.captchaRequired')
      return
    }
  }

  const epoch = emailEpoch
  const challenge = getCaptchaPayload()
  const challengeKey = JSON.stringify(challenge)
  sending.value = true
  try {
    await userAuthStore.sendVerifyCode({
      email: currentEmail,
      purpose: 'reset',
      captcha_payload: challenge,
    })
    if (current()) startCountdown()
  } catch (err: any) {
    if (!current() || epoch !== emailEpoch || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.forgot.errors.sendCodeFailed')
    if (challengeKey !== JSON.stringify(getCaptchaPayload())) return
    if (captchaProvider.value === 'image') {
      imageCaptchaRef.value?.refresh()
    }
    if (captchaProvider.value === 'turnstile') {
      turnstileRef.value?.reset()
      turnstileToken.value = ''
    }
  } finally {
    sending.value = false
  }
}

const performReset = async () => {
  const current = captureView()
  if (!current() || submitting.value || sending.value || userAuthStore.loading) return
  error.value = ''
  if (!email.value || !code.value || !newPassword.value) return
  const epoch = formEpoch
  submitting.value = true
  try {
    await userAuthStore.forgotPassword({
      email: email.value,
      code: code.value,
      new_password: newPassword.value
    })
    if (current() && epoch === formEpoch) router.push('/auth/login')
  } catch (err: any) {
    if (!current() || epoch !== formEpoch || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.forgot.errors.resetFailed')
  } finally { submitting.value = false }
}

const handleSendCode = performSendCode
const handleReset = performReset

onMounted(async () => {
  mounted = true
  await appStore.loadConfig(true)
})
onBeforeUnmount(() => {
  mounted = false
  disposed = true
  stopCountdown()
  newPassword.value = ''
  code.value = ''
  captchaPayload.value = {}
  turnstileToken.value = ''
})
</script>
