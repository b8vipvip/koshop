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
          {{ t('auth.register.title') }}
        </span>
      </div>

      <div class="theme-auth-card">
        <div v-if="!registrationEnabled" class="py-8 text-center">
          <p class="text-sm theme-text-muted">{{ t('auth.register.registrationDisabled') }}</p>
          <router-link to="/auth/login" class="mt-4 inline-block theme-link text-sm font-semibold">
            {{ t('auth.register.hasAccount') }}
          </router-link>
        </div>

        <template v-else>
        <div class="mb-8 text-center">
          <p class="text-xs font-semibold uppercase tracking-[0.22em] theme-text-accent">{{ brandSiteName }}</p>
          <h1 class="mt-3 text-3xl font-black theme-text-primary">{{ t('auth.register.title') }}</h1>
          <p class="mt-2 text-sm theme-text-muted">{{ t('auth.register.subtitle') }}</p>
        </div>

        <form class="theme-auth-form" @submit.prevent="handleRegister">
          <div>
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
              {{ t('auth.register.emailLabel') }}
            </label>
            <div v-if="emailDomainSelectionRequired" class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)]">
              <input
                v-model="emailLocalPart"
                type="text"
                required
                autocomplete="username"
                class="w-full form-input-lg"
                :class="{ 'ring-2 ring-red-400/50': formValidation.hasError('email') }"
                :placeholder="t('auth.register.emailLocalPlaceholder')"
                @blur="touchRegistrationEmail"
              />
              <select
                v-model="selectedEmailDomain"
                required
                class="w-full form-input-lg"
                :class="{ 'ring-2 ring-red-400/50': formValidation.hasError('email') }"
                @change="touchRegistrationEmail"
                @blur="touchRegistrationEmail"
              >
                <option v-for="domain in allowedEmailDomains" :key="domain" :value="domain">
                  @{{ domain }}
                </option>
              </select>
            </div>
            <input
              v-else
              v-model="email"
              type="email"
              required
              class="w-full form-input-lg"
              :class="{ 'ring-2 ring-red-400/50': formValidation.hasError('email') }"
              :placeholder="t('auth.register.emailPlaceholder')"
              @blur="touchRegistrationEmail"
            />
            <p v-if="formValidation.hasError('email')" class="mt-1.5 text-xs text-red-500">
              {{ formValidation.getError('email') }}
            </p>
            <p v-else-if="emailDomainSelectionRequired" class="mt-1.5 text-xs theme-text-muted">
              {{ t('auth.register.emailDomainSelectHint') }}
            </p>
            <p v-else-if="emailDomainAllowlistEnabled" class="mt-1.5 text-xs theme-text-muted">
              {{ allowedEmailDomains.length > 0
                ? t('auth.register.allowedEmailDomainsHint', { domains: allowedEmailDomainsText })
                : t('auth.register.noAllowedEmailDomainsHint') }}
            </p>
          </div>

          <div>
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
              {{ t('auth.register.passwordLabel') }}
            </label>
            <div class="relative">
              <input
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                required
                class="w-full form-input-lg pr-10"
                :class="{ 'ring-2 ring-red-400/50': formValidation.hasError('password') }"
                :placeholder="t('auth.register.passwordPlaceholder')"
                @blur="formValidation.touchField('password', password)"
              />
              <button
                type="button"
                class="absolute right-3 top-1/2 -translate-y-1/2 theme-text-muted hover:theme-text-primary transition-colors"
                @click="showPassword = !showPassword"
              >
                <svg v-if="showPassword" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                </svg>
                <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                </svg>
              </button>
            </div>
            <p v-if="formValidation.hasError('password')" class="mt-1.5 text-xs text-red-500">
              {{ formValidation.getError('password') }}
            </p>
            <div v-if="password && !formValidation.hasError('password')" class="mt-2 flex items-center gap-2">
              <div class="flex flex-1 gap-1">
                <div class="h-1 flex-1 rounded-full transition-colors" :class="passwordStrength === 'weak' ? 'bg-red-400' : passwordStrength === 'medium' ? 'bg-yellow-400' : 'bg-green-400'" />
                <div class="h-1 flex-1 rounded-full transition-colors" :class="passwordStrength === 'medium' ? 'bg-yellow-400' : passwordStrength === 'strong' ? 'bg-green-400' : 'bg-gray-200 dark:bg-gray-700'" />
                <div class="h-1 flex-1 rounded-full transition-colors" :class="passwordStrength === 'strong' ? 'bg-green-400' : 'bg-gray-200 dark:bg-gray-700'" />
              </div>
              <span class="text-[11px] font-medium" :class="passwordStrength === 'weak' ? 'text-red-500' : passwordStrength === 'medium' ? 'text-yellow-500' : 'text-green-500'">
                {{ t(`formValidation.passwordStrength.${passwordStrength}`) }}
              </span>
            </div>
          </div>

          <div v-if="emailVerificationEnabled && sendCodeCaptchaEnabled">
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

          <div v-if="emailVerificationEnabled">
            <label class="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] theme-text-muted">
              <svg class="w-3.5 h-3.5 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
              {{ t('auth.register.codeLabel') }}
            </label>
            <div class="flex flex-col gap-2 sm:flex-row">
              <input
                v-model="code"
                type="text"
                required
                class="min-w-0 flex-1 form-input-lg"
                :placeholder="t('auth.register.codePlaceholder')"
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

          <label class="flex items-start gap-3 rounded-xl border theme-surface-soft px-4 py-3 text-sm theme-text-secondary transition-colors">
            <input
              v-model="agreed"
              type="checkbox"
              class="mt-0.5 h-4 w-4 rounded border-gray-300 theme-accent-checkbox dark:border-white/20 dark:bg-black/20"
            />
            <span class="leading-6">
              {{ t('auth.register.agreementPrefix') }}
              <router-link to="/privacy" target="_blank" rel="noopener noreferrer" class="font-semibold theme-link">
                {{ t('footer.privacy') }}
              </router-link>
              {{ t('auth.register.agreementAnd') }}
              <router-link to="/terms" target="_blank" rel="noopener noreferrer" class="font-semibold theme-link">
                {{ t('footer.terms') }}
              </router-link>
            </span>
          </label>

          <div
            v-if="error"
            class="rounded-xl border theme-alert-danger px-4 py-3 text-center text-sm"
          >
            {{ error }}
          </div>

          <button
            type="submit"
            :disabled="userAuthStore.loading || submitting || !agreed"
            class="inline-flex w-full items-center justify-center rounded-xl theme-btn-primary px-4 py-3 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg v-if="!userAuthStore.loading" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" />
            </svg>
            {{ userAuthStore.loading ? t('auth.register.creating') : t('auth.register.create') }}
          </button>
        </form>
        </template>
      </div>

      <div class="mt-4 text-center">
        <router-link
          to="/auth/login"
          class="theme-link-muted text-sm"
        >
          {{ t('auth.register.hasAccount') }}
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
import { useFormValidation, getPasswordStrength } from '../../composables/useFormValidation'

const router = useRouter()
const userAuthStore = useUserAuthStore()
const appStore = useAppStore()
const { t } = useI18n()

const brandSiteName = computed(() => {
  const siteName = String(appStore.config?.brand?.site_name || '').trim()
  return siteName !== '' ? siteName : 'Dujiao-Next'
})

const email = ref('')
const emailLocalPart = ref('')
const selectedEmailDomain = ref('')
const password = ref('')
const showPassword = ref(false)
const code = ref('')
const agreed = ref(false)

const passwordStrength = computed(() => getPasswordStrength(password.value))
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
let registrationDispatched = false
const submitting = ref(false)
const captureView = () => {
  const token = userAuthStore.token
  const storage = localStorage.getItem('user_token')
  return () => mounted && !disposed && token === userAuthStore.token && storage === localStorage.getItem('user_token')
}

const captchaConfig = computed(() => appStore.config?.captcha || null)
const captchaProvider = computed(() => String(captchaConfig.value?.provider || 'none'))
const sendCodeCaptchaEnabled = computed(() => !!captchaConfig.value?.scenes?.register_send_code && captchaProvider.value !== 'none')
const turnstileSiteKey = computed(() => String(captchaConfig.value?.turnstile?.site_key || ''))
const registrationEnabled = computed(() => appStore.config?.registration_enabled !== false)
const emailVerificationEnabled = computed(() => appStore.config?.email_verification_enabled !== false)
const emailDomainAllowlistEnabled = computed(() => appStore.config?.email_domain_allowlist_enabled === true)
const allowedEmailDomains = computed(() => {
  const raw = appStore.config?.allowed_email_domains
  if (!Array.isArray(raw)) return []

  const seen = new Set<string>()
  const domains: string[] = []
  raw
    .map((item) => String(item || '').trim().replace(/^@+/, '').toLowerCase())
    .filter(Boolean)
    .forEach((domain) => {
      if (seen.has(domain)) return
      seen.add(domain)
      domains.push(domain)
    })
  return domains
})
const allowedEmailDomainsText = computed(() => allowedEmailDomains.value.join(', '))
const emailDomainSelectionRequired = computed(() => emailDomainAllowlistEnabled.value && allowedEmailDomains.value.length > 0)

watch(allowedEmailDomains, (domains) => {
  if (domains.length === 0) {
    selectedEmailDomain.value = ''
    return
  }
  if (!domains.includes(selectedEmailDomain.value)) {
    selectedEmailDomain.value = domains[0] || ''
  }
}, { immediate: true })

const registrationEmail = computed(() => {
  if (!emailDomainSelectionRequired.value) return email.value.trim()
  const localPart = emailLocalPart.value.trim()
  const domain = selectedEmailDomain.value.trim()
  if (!localPart || !domain) return ''
  return `${localPart}@${domain}`
})
watch(registrationEmail, () => { emailEpoch++; code.value = '' }, { flush: 'sync' })

const getEmailDomain = (value: string): string => {
  const normalized = value.trim().toLowerCase()
  const at = normalized.lastIndexOf('@')
  if (at <= 0 || at === normalized.length - 1) return ''
  return normalized.slice(at + 1)
}

const emailDomainRule = (value: string): string | null => {
  if (!emailDomainAllowlistEnabled.value) return null
  const domain = getEmailDomain(value)
  if (!domain) return null
  if (allowedEmailDomains.value.length === 0) {
    return t('auth.register.errors.emailDomainUnavailable')
  }
  if (allowedEmailDomains.value.includes(domain)) return null
  return t('auth.register.errors.emailDomainNotAllowed', { domains: allowedEmailDomainsText.value })
}

const touchRegistrationEmail = () => {
  formValidation.touchField('email', registrationEmail.value)
}

const formValidation = useFormValidation(['email', 'password'])
formValidation.addRule('email', formValidation.requiredRule())
formValidation.addRule('email', formValidation.emailRule())
formValidation.addRule('email', emailDomainRule)
formValidation.addRule('password', formValidation.requiredRule())
formValidation.addRule('password', formValidation.minLengthRule(6))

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
  const currentEmail = registrationEmail.value
  if (!currentEmail) {
    error.value = t('auth.register.errors.emailRequired')
    return
  }
  touchRegistrationEmail()
  if (formValidation.hasError('email')) return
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
      purpose: 'register',
      captcha_payload: challenge,
    })
    if (current()) startCountdown()
  } catch (err: any) {
    if (!current() || epoch !== emailEpoch || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.register.errors.sendCodeFailed')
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

const performRegister = async () => {
  const current = captureView()
  if (!current() || submitting.value || sending.value || userAuthStore.loading) return
  error.value = ''
  const currentEmail = registrationEmail.value
  if (!formValidation.validateAll({ email: currentEmail, password: password.value })) return
  if (emailVerificationEnabled.value && !code.value) return
  if (!agreed.value) {
    error.value = t('auth.register.errors.agreementRequired')
    return
  }
  submitting.value = true
  registrationDispatched = true
  try {
    await userAuthStore.register({
      email: currentEmail,
      password: password.value,
      code: emailVerificationEnabled.value ? code.value : '',
      agreement_accepted: agreed.value,
    })
    // A verified registration may itself commit the new token. It still belongs
    // only to the submitting live view; the store protects credential ownership.
    if (mounted && !disposed) router.push('/me/orders')
  } catch (err: any) {
    if (!current() || err?.code === 'STALE_AUTH_INTENT') return
    error.value = err.message || t('auth.register.errors.registerFailed')
  } finally { submitting.value = false }
}

const handleSendCode = performSendCode
const handleRegister = performRegister

onMounted(async () => {
  mounted = true
  await appStore.loadConfig(true)
})
onBeforeUnmount(() => {
  mounted = false
  disposed = true
  stopCountdown()
  if (registrationDispatched) userAuthStore.clearChallenge()
  password.value = ''
  code.value = ''
  captchaPayload.value = {}
  turnstileToken.value = ''
})
</script>
