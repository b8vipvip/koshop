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
          {{ t('navbar.personalCenter') }}
        </span>
      </div>

      <div class="theme-auth-card">
        <div class="mb-8 text-center">
          <p class="text-xs font-semibold uppercase tracking-[0.22em] theme-text-accent">{{ brandSiteName }}</p>
          <h1 class="mt-3 text-3xl font-black theme-text-primary">
            {{ step === 'totp' ? t('auth.login.totp.title') : t('auth.login.title') }}
          </h1>
          <p class="mt-2 text-sm theme-text-muted">
            {{ step === 'totp' ? t('auth.login.totp.subtitle') : t('auth.login.subtitle') }}
          </p>
        </div>

        <form
          v-if="step === 'totp'"
          class="theme-auth-form"
          @submit.prevent="handleVerify2FA"
        >
          <div class="rounded-xl border theme-pill-neutral px-4 py-2 text-center text-xs theme-text-muted">
            {{ t('auth.login.totp.countdown', { seconds: challengeRemainingSeconds }) }}
          </div>

          <FormField
            v-if="totpMode === 'code'"
            :label="t('auth.login.totp.codeLabel')"
          >
            <template #default="{ id }">
              <input
                :id="id"
                v-model="totpCode"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="6"
                class="w-full form-input-lg tracking-[0.4em] text-center"
                :placeholder="t('auth.login.totp.codePlaceholder')"
              />
            </template>
          </FormField>

          <FormField
            v-else
            :label="t('auth.login.totp.recoveryLabel')"
          >
            <template #default="{ id }">
              <input
                :id="id"
                v-model="recoveryCode"
                autocomplete="off"
                class="w-full form-input-lg"
                :placeholder="t('auth.login.totp.recoveryPlaceholder')"
              />
            </template>
          </FormField>

          <div class="text-center">
            <button
              type="button"
              class="theme-link-muted text-xs"
              @click="totpMode = totpMode === 'code' ? 'recovery' : 'code'"
            >
              {{ totpMode === 'code' ? t('auth.login.totp.useRecovery') : t('auth.login.totp.useCode') }}
            </button>
          </div>

          <div
            v-if="error"
            class="rounded-xl border theme-alert-danger px-4 py-3 text-center text-sm"
          >
            {{ error }}
          </div>

          <button
            type="submit"
            :disabled="userAuthStore.loading"
            class="inline-flex w-full items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {{ userAuthStore.loading ? t('auth.login.totp.verifying') : t('auth.login.totp.submit') }}
          </button>

          <div class="text-center">
            <button
              type="button"
              class="theme-link-muted text-xs"
              @click="cancel2FA"
            >
              {{ t('auth.login.totp.cancel') }}
            </button>
          </div>
        </form>

        <form
          v-else
          class="theme-auth-form"
          @submit.prevent="handleLogin"
        >
          <FormField
            :label="t('auth.login.emailLabel')"
            :error="formValidation.getError('email')"
          >
            <template #icon>
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
            </template>
            <template #default="{ id, hasError, describedBy }">
              <input
                :id="id"
                v-model="email"
                type="email"
                required
                class="w-full form-input-lg"
                :class="{ 'ring-2 ring-red-400/50': hasError }"
                :aria-invalid="hasError"
                :aria-describedby="describedBy"
                :placeholder="t('auth.login.emailPlaceholder')"
                @blur="formValidation.touchField('email', email)"
              />
            </template>
          </FormField>

          <FormField
            :label="t('auth.login.passwordLabel')"
            :error="formValidation.getError('password')"
          >
            <template #icon>
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </template>
            <template #default="{ id, hasError, describedBy }">
              <div class="relative">
                <input
                  :id="id"
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  required
                  class="w-full form-input-lg pr-10"
                  :class="{ 'ring-2 ring-red-400/50': hasError }"
                  :aria-invalid="hasError"
                  :aria-describedby="describedBy"
                  :placeholder="t('auth.login.passwordPlaceholder')"
                  @blur="formValidation.touchField('password', password)"
                />
                <button
                  type="button"
                  class="absolute right-3 top-1/2 -translate-y-1/2 theme-text-muted hover:theme-text-primary transition-colors"
                  :aria-label="showPassword ? t('auth.common.hidePassword') : t('auth.common.showPassword')"
                  @click="showPassword = !showPassword"
                >
                  <svg v-if="showPassword" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                  </svg>
                  <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                </button>
              </div>
            </template>
          </FormField>

          <div v-if="loginCaptchaEnabled">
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
              :disabled="userAuthStore.loading"
              @config-stale="handleCaptchaConfigStale"
            />
            <TurnstileCaptcha
              v-else-if="captchaProvider === 'turnstile'"
              ref="turnstileRef"
              v-model="turnstileToken"
              :site-key="turnstileSiteKey"
            />
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 text-xs theme-text-muted">
            <label class="inline-flex items-center gap-2">
              <input v-model="rememberMe" type="checkbox" class="h-4 w-4 theme-accent-checkbox" />
              {{ t('auth.login.rememberMe') }}
            </label>
            <router-link
              v-if="emailVerificationEnabled"
              to="/auth/forgot"
              class="font-medium theme-link-muted"
            >
              {{ t('auth.login.forgot') }}
            </router-link>
          </div>

          <div
            v-if="info"
            class="rounded-xl border theme-alert-success px-4 py-3 text-center text-sm"
          >
            {{ info }}
          </div>

          <div
            v-if="error"
            class="rounded-xl border theme-alert-danger px-4 py-3 text-center text-sm"
          >
            {{ error }}
          </div>

          <button
            type="submit"
            :disabled="userAuthStore.loading"
            class="inline-flex w-full items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg v-if="!userAuthStore.loading" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
            </svg>
            {{ userAuthStore.loading ? t('auth.login.submitting') : t('auth.login.submit') }}
          </button>

          <div v-if="showTelegramWidget" class="space-y-3 pt-1">
            <div class="flex items-center gap-3 text-[11px] uppercase tracking-[0.12em] theme-text-muted">
              <span class="h-px flex-1 border-t border-gray-200/80 dark:border-white/10"></span>
              <span>{{ t('auth.login.telegramOr') }}</span>
              <span class="h-px flex-1 border-t border-gray-200/80 dark:border-white/10"></span>
            </div>
            <div ref="telegramWidgetRef" class="flex justify-center"></div>
            <p class="text-center text-xs theme-text-muted">
              {{ t('auth.login.telegramHint') }}
            </p>
          </div>
          <div v-else-if="showTelegramOidc" class="space-y-3 pt-1">
            <div class="flex items-center gap-3 text-[11px] uppercase tracking-[0.12em] theme-text-muted">
              <span class="h-px flex-1 border-t border-gray-200/80 dark:border-white/10"></span>
              <span>{{ t('auth.login.telegramOr') }}</span>
              <span class="h-px flex-1 border-t border-gray-200/80 dark:border-white/10"></span>
            </div>
            <button
              type="button"
              class="inline-flex w-full items-center justify-center rounded-xl border theme-btn-secondary px-4 py-3 text-sm font-semibold"
              @click="startTelegramOidc" :disabled="oidcStarting || userAuthStore.loading"
            >
              {{ t('auth.login.telegramOidcButton') }}
            </button>
            <p class="text-center text-xs theme-text-muted">
              {{ t('auth.login.telegramOidcHint') }}
            </p>
          </div>
          <div v-else-if="showMiniAppLoginHint" class="space-y-3 pt-1">
            <div class="flex items-center gap-3 text-[11px] uppercase tracking-[0.12em] theme-text-muted">
              <span class="h-px flex-1 border-t border-gray-200/80 dark:border-white/10"></span>
              <span>{{ t('auth.login.telegramOr') }}</span>
              <span class="h-px flex-1 border-t border-gray-200/80 dark:border-white/10"></span>
            </div>
            <p class="text-center text-xs theme-text-muted">
              {{ attemptingMiniAppLogin ? t('auth.login.telegramMiniAppLoggingIn') : t('auth.login.telegramMiniAppHint') }}
            </p>
          </div>
          <div v-if="showTelegramMiniAppEntry" class="space-y-2 pt-1">
            <p class="text-center text-xs theme-text-muted">
              {{ t('auth.login.telegramMiniAppEntryHint') }}
            </p>
            <button
              type="button"
              class="inline-flex w-full items-center justify-center rounded-xl border theme-btn-secondary px-4 py-3 text-sm font-semibold"
              @click="openTelegramMiniAppEntry"
            >
              {{ t('auth.login.telegramMiniAppEntryAction') }}
            </button>
          </div>
        </form>
      </div>

      <div v-if="registrationEnabled" class="mt-4 text-center">
        <router-link
          to="/auth/register"
          class="theme-link-muted text-sm"
        >
          {{ t('auth.login.noAccount') }}
        </router-link>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUserAuthStore } from '../../stores/userAuth'
import { useI18n } from 'vue-i18n'
import { safeAuthRedirect, safeAuthorizationUrl } from '../../utils/authNavigation.mjs'
import { useAppStore } from '../../stores/app'
import { useTelegramMiniAppStore } from '../../stores/telegramMiniApp'
import { buildTelegramMiniAppEntryLink, isTelegramUrlEnvironment, openTelegramCompatibleLink } from '../../utils/telegramMiniApp'
import { userAuthAPI } from '../../api'
import type { CaptchaPayload, TelegramAuthPayload } from '../../api'
import ImageCaptcha from '../../components/captcha/ImageCaptcha.vue'
import TurnstileCaptcha from '../../components/captcha/TurnstileCaptcha.vue'
import FormField from '../../components/FormField.vue'
import { useFormValidation } from '../../composables/useFormValidation'

const router = useRouter()
const route = useRoute()
const userAuthStore = useUserAuthStore()
const appStore = useAppStore()
const telegramMiniAppStore = useTelegramMiniAppStore()
const { t } = useI18n()

const brandSiteName = computed(() => {
  const siteName = String(appStore.config?.brand?.site_name || '').trim()
  return siteName !== '' ? siteName : 'Dujiao-Next'
})

const email = ref('')
const password = ref('')
const showPassword = ref(false)
const rememberMe = ref(true)

const step = ref<'password' | 'totp'>('password')
const totpMode = ref<'code' | 'recovery'>('code')
const totpCode = ref('')
const recoveryCode = ref('')
const challengeRemainingSeconds = ref(0)
let challengeTimer: ReturnType<typeof setInterval> | null = null

const formValidation = useFormValidation(['email', 'password'])
formValidation.addRule('email', formValidation.requiredRule())
formValidation.addRule('email', formValidation.emailRule())
formValidation.addRule('password', formValidation.requiredRule())
const error = ref('')
const info = ref('')
const captchaPayload = ref<CaptchaPayload>({})
const turnstileToken = ref('')
const imageCaptchaRef = ref<InstanceType<typeof ImageCaptcha> | null>(null)
const turnstileRef = ref<InstanceType<typeof TurnstileCaptcha> | null>(null)
const telegramWidgetRef = ref<HTMLDivElement | null>(null)

const captchaConfig = computed(() => appStore.config?.captcha || null)
const captchaProvider = computed(() => String(captchaConfig.value?.provider || 'none'))
const loginCaptchaEnabled = computed(() => !!captchaConfig.value?.scenes?.login && captchaProvider.value !== 'none')
const turnstileSiteKey = computed(() => String(captchaConfig.value?.turnstile?.site_key || ''))
const telegramConfig = computed(() => appStore.config?.telegram_auth || null)
const telegramBotUsername = computed(() => String(telegramConfig.value?.bot_username || '').trim())
const telegramMiniAppURL = computed(() => String(telegramConfig.value?.mini_app_url || '').trim())
const telegramEnabled = computed(() => !!telegramConfig.value?.enabled && telegramBotUsername.value !== '')
const telegramLoginMode = computed(() => String(telegramConfig.value?.mode || '').trim())
const isWidgetMode = computed(() => telegramLoginMode.value === 'widget' || (telegramLoginMode.value === '' && telegramEnabled.value))
const registrationEnabled = computed(() => appStore.config?.registration_enabled !== false)
const emailVerificationEnabled = computed(() => appStore.config?.email_verification_enabled !== false)
const isTelegramUrlEnv = isTelegramUrlEnvironment()
const isTelegramMiniApp = computed(() => (telegramMiniAppStore.isMiniApp && telegramMiniAppStore.isReady) || isTelegramUrlEnv)
const miniAppInitData = computed(() => String(telegramMiniAppStore.initData || '').trim())
const showTelegramWidget = computed(() => isWidgetMode.value && telegramEnabled.value && !isTelegramMiniApp.value)
const showTelegramOidc = computed(() => telegramLoginMode.value === 'oidc' && telegramEnabled.value && !isTelegramMiniApp.value)
const showMiniAppLoginHint = computed(() => isTelegramMiniApp.value)
const telegramMiniAppEntryLink = computed(() => buildTelegramMiniAppEntryLink(telegramBotUsername.value, telegramMiniAppURL.value))
const showTelegramMiniAppEntry = computed(() => !isTelegramMiniApp.value && telegramMiniAppEntryLink.value !== '')
let telegramCallbackName: string | null = null
let viewMounted = false
let viewDisposed = false
let loginEpoch = 0
let ownsCredential = false
const oidcStarting = ref(false)
const beginCredentialView = () => {
  if (!viewMounted || viewDisposed || userAuthStore.loading || userAuthStore.token) return null
  const epoch = ++loginEpoch
  ownsCredential = true
  return () => !viewDisposed && viewMounted && loginEpoch === epoch
}

const miniAppLoginAttempted = ref(false)
const attemptingMiniAppLogin = ref(false)

const getCaptchaPayload = (): CaptchaPayload | undefined => {
  if (!loginCaptchaEnabled.value) return undefined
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
  await appStore.loadConfig(true)
  captchaPayload.value = {}
  turnstileToken.value = ''
}

const redirectAfterLogin = () => {
  return router.push(safeAuthRedirect(route.query.redirect))
}

const openTelegramMiniAppEntry = () => {
  if (telegramMiniAppEntryLink.value === '') return
  openTelegramCompatibleLink(telegramMiniAppEntryLink.value)
}

const performLogin = async () => {
  if (!viewMounted || viewDisposed || userAuthStore.loading || step.value !== 'password') return
  error.value = ''
  if (!formValidation.validateAll({ email: email.value, password: password.value })) return

  if (loginCaptchaEnabled.value && captchaProvider.value === 'image') {
    if (!captchaPayload.value.captcha_id || !captchaPayload.value.captcha_code) {
      error.value = t('auth.common.captchaRequired')
      return
    }
  }

  if (loginCaptchaEnabled.value && captchaProvider.value === 'turnstile') {
    if (!turnstileToken.value) {
      error.value = t('auth.common.captchaRequired')
      return
    }
  }

  const current = beginCredentialView()
  if (!current) return
  try {
    const result = await userAuthStore.login({
      email: email.value,
      password: password.value,
      remember_me: rememberMe.value,
      captcha_payload: getCaptchaPayload(),
    })
    if (!current()) return
    if (result && result.requiresTotp) {
      enter2FAStep()
      return
    }
    await redirectAfterLogin()
  } catch (err: any) {
    if (!current() || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.login.error')
    if (captchaProvider.value === 'image') {
      imageCaptchaRef.value?.refresh()
    }
    if (captchaProvider.value === 'turnstile') {
      turnstileRef.value?.reset()
      turnstileToken.value = ''
    }
  }
}

const handleLogin = performLogin

const stopChallengeCountdown = () => {
  if (challengeTimer) {
    clearInterval(challengeTimer)
    challengeTimer = null
  }
}

const startChallengeCountdown = () => {
  stopChallengeCountdown()
  const tick = () => {
    const expiresAt = userAuthStore.challengeExpiresAt
    if (!expiresAt) {
      challengeRemainingSeconds.value = 0
      stopChallengeCountdown()
      return
    }
    const diff = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000))
    challengeRemainingSeconds.value = diff
    if (diff <= 0) {
      stopChallengeCountdown()
      cancel2FA()
      error.value = t('auth.login.totp.expired')
    }
  }
  tick()
  if (step.value === 'totp' && challengeRemainingSeconds.value > 0) challengeTimer = setInterval(tick, 1000)
}

const cancel2FA = () => {
  loginEpoch++
  stopChallengeCountdown()
  userAuthStore.clearChallenge()
  step.value = 'password'
  totpCode.value = ''
  recoveryCode.value = ''
  challengeRemainingSeconds.value = 0
}

const performVerify2FA = async () => {
  if (!viewMounted || viewDisposed || userAuthStore.loading || step.value !== 'totp') return
  error.value = ''
  if (!userAuthStore.challengeToken) return
  if (totpMode.value === 'code') {
    const code = totpCode.value.trim()
    if (code === '') {
      error.value = t('auth.login.totp.codeRequired')
      return
    }
    const current = beginCredentialView()
    if (!current) return
    try {
      await userAuthStore.verify2FA({ code })
      if (!current()) return
      stopChallengeCountdown()
      await redirectAfterLogin()
    } catch (err: any) {
      if (!current() || err?.code === 'STALE_AUTH_INTENT') return
      error.value = err.message || t('auth.login.totp.verifyFailed')
      totpCode.value = ''
    }
    return
  }
  const rc = recoveryCode.value.trim()
  if (rc === '') {
    error.value = t('auth.login.totp.recoveryRequired')
    return
  }
  const current = beginCredentialView()
  if (!current) return
  try {
    await userAuthStore.verify2FA({ recovery_code: rc })
    if (!current()) return
    stopChallengeCountdown()
    await redirectAfterLogin()
  } catch (err: any) {
    if (!current() || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.login.totp.verifyFailed')
    recoveryCode.value = ''
  }
}

const handleVerify2FA = performVerify2FA

const buildTelegramPayload = (raw: any): TelegramAuthPayload | null => {
  const id = Number(raw?.id)
  const authDate = Number(raw?.auth_date)
  const hash = String(raw?.hash || '').trim()
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(authDate) || authDate <= 0 || hash === '') {
    return null
  }
  return {
    id,
    first_name: String(raw?.first_name || '').trim(),
    last_name: String(raw?.last_name || '').trim(),
    username: String(raw?.username || '').trim(),
    photo_url: String(raw?.photo_url || '').trim(),
    auth_date: authDate,
    hash,
  }
}

const enter2FAStep = () => {
  step.value = 'totp'
  totpMode.value = 'code'
  totpCode.value = ''
  recoveryCode.value = ''
  startChallengeCountdown()
}

const handleTelegramAuth = async (raw: any) => {
  if (!viewMounted || viewDisposed || userAuthStore.loading || step.value !== 'password') return
  error.value = ''
  const payload = buildTelegramPayload(raw)
  if (!payload) {
    error.value = t('auth.login.telegramInvalidPayload')
    return
  }
  const current = beginCredentialView()
  if (!current) return
  try {
    const result = await userAuthStore.telegramLogin(payload)
    if (!current()) return
    if (result && result.requiresTotp) {
      enter2FAStep()
      return
    }
    await redirectAfterLogin()
  } catch (err: any) {
    if (!current() || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.login.telegramLoginFailed')
  }
}

const tryTelegramMiniAppLogin = async () => {
  if (!viewMounted || viewDisposed || step.value !== 'password' || !isTelegramMiniApp.value || miniAppInitData.value === '' || miniAppLoginAttempted.value || attemptingMiniAppLogin.value) {
    return
  }

  const current = beginCredentialView()
  if (!current) return
  miniAppLoginAttempted.value = true
  attemptingMiniAppLogin.value = true
  error.value = ''

  try {
    const result = await userAuthStore.telegramMiniAppLogin(miniAppInitData.value)
    if (!current()) return
    if (result && result.requiresTotp) {
      enter2FAStep()
      return
    }
    await redirectAfterLogin()
  } catch (err: any) {
    if (!current() || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.login.telegramLoginFailed')
  } finally {
    attemptingMiniAppLogin.value = false
  }
}

const clearTelegramWidget = () => {
  if (telegramCallbackName) delete (window as Window & Record<string, any>)[telegramCallbackName]
  telegramCallbackName = null
  if (telegramWidgetRef.value) {
    telegramWidgetRef.value.innerHTML = ''
  }
}

const startTelegramOidc = async () => {
  if (!viewMounted || viewDisposed || oidcStarting.value || userAuthStore.loading || userAuthStore.token || step.value !== 'password') return
  const epoch = ++loginEpoch
  const stored = localStorage.getItem('user_token')
  const current = () => viewMounted && !viewDisposed && epoch === loginEpoch && !userAuthStore.token
    && localStorage.getItem('user_token') === stored
  const redirect = safeAuthRedirect(route.query.redirect, '')
  oidcStarting.value = true
  error.value = ''
  try {
    const res = await userAuthAPI.telegramOidcStart()
    if (!current()) return
    const url = safeAuthorizationUrl(res?.data?.data?.auth_url)
    if (!url) {
      error.value = t('auth.login.telegramLoginFailed')
      return
    }
    // Do not overwrite another flow's metadata before this start succeeds.
    sessionStorage.removeItem('tg_oidc_intent')
    if (redirect) sessionStorage.setItem('tg_oidc_redirect', redirect)
    else sessionStorage.removeItem('tg_oidc_redirect')
    window.location.href = url
  } catch (err: any) {
    if (current()) error.value = err?.message || t('auth.login.telegramLoginFailed')
  } finally { oidcStarting.value = false }
}

const renderTelegramWidget = () => {
  if (!viewMounted || viewDisposed || telegramLoginMode.value === 'oidc') {
    clearTelegramWidget()
    return
  }
  if (!showTelegramWidget.value || !telegramWidgetRef.value) {
    clearTelegramWidget()
    return
  }
  clearTelegramWidget()
  const callback = '__dujiaoUserTelegramLogin_' + (globalThis.crypto?.randomUUID?.() || (Date.now() + '_' + Math.random().toString(36).slice(2))).replace(/-/g, '')
  telegramCallbackName = callback
  const owns = () => viewMounted && !viewDisposed && telegramCallbackName === callback && showTelegramWidget.value && step.value === 'password'
  ;(window as Window & Record<string, any>)[callback] = (raw: any) => { if (owns()) void handleTelegramAuth(raw) }
  const script = document.createElement('script')
  script.async = true
  script.src = 'https://telegram.org/js/telegram-widget.js?22'
  script.setAttribute('data-telegram-login', telegramBotUsername.value)
  script.setAttribute('data-size', 'large')
  script.setAttribute('data-userpic', 'false')
  script.setAttribute('data-request-access', 'write')
  script.setAttribute('data-onauth', `${callback}(user)`)
  script.onerror = () => {
    if (!owns()) return
    error.value = t('auth.login.telegramWidgetLoadFailed')
  }
  telegramWidgetRef.value.appendChild(script)
}

onMounted(async () => {
  viewMounted = true
  await appStore.loadConfig(true)
  if (!viewMounted || viewDisposed) return
  renderTelegramWidget()

  if (route.query.tg2fa === '1' && userAuthStore.challengeToken) {
    enter2FAStep()
    const nextQuery = { ...route.query }
    delete nextQuery.tg2fa
    router.replace({ path: route.path, query: nextQuery })
  }

  const reason = typeof route.query.reason === 'string' ? route.query.reason : ''
  if (reason === 'password_changed') {
    info.value = t('auth.login.passwordChangedTip')
    const nextQuery = { ...route.query }
    delete nextQuery.reason
    router.replace({ path: route.path, query: nextQuery })
  }

  await tryTelegramMiniAppLogin()
})

watch([showTelegramWidget, telegramBotUsername], () => {
  renderTelegramWidget()
})

watch([isTelegramMiniApp, miniAppInitData], () => {
  void tryTelegramMiniAppLogin()
})

onBeforeUnmount(() => {
  viewDisposed = true
  viewMounted = false
  loginEpoch++
  if (ownsCredential || step.value === 'totp') userAuthStore.clearChallenge()
  clearTelegramWidget()
  stopChallengeCountdown()
  password.value = ''
  totpCode.value = ''
  recoveryCode.value = ''
})
</script>
