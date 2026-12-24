import { defineStore } from 'pinia'
import { ref, computed, watch, onScopeDispose } from 'vue'
import { useRouter } from 'vue-router'
import { userAuthAPI } from '../api'
import { bindStorefrontAuthToken } from '../api/client'

export const useUserAuthStore = defineStore('user-auth', () => {
    const router = useRouter()

    const invalidAuthReceipt = () => Object.assign(new Error('登录响应不完整，请重试。'), { code: 'INVALID_AUTH_RECEIPT' })
    const isRecord = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value)
    const validToken = (value: unknown): value is string =>
        typeof value === 'string' && value.length > 0 && !/[\s\u0000-\u001f\u007f]/.test(value)
        && value !== 'undefined' && value !== 'null'
    const validUser = (value: unknown): value is Record<string, any> => {
        if (!isRecord(value)) return false
        const id = value.id
        if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0
        return typeof id === 'string' && /^[1-9][0-9]*$/.test(id) && id.length <= 20
            && (id.length < 20 || id <= '18446744073709551615')
    }

    const storedToken = localStorage.getItem('user_token')
    const storedUser = localStorage.getItem('user_profile')
    const token = ref<string>(validToken(storedToken) ? storedToken : '')
    let parsedUser: Record<string, any> | null = null
    if (token.value && storedUser) {
        try {
            const parsed = JSON.parse(storedUser)
            if (validUser(parsed)) parsedUser = parsed
        } catch {
            console.error('Invalid stored user profile')
        }
    }
    // Old clients could persist "undefined" as a bearer or a profile without
    // a real identity. Do not resurrect either as an authenticated session.
    // Missing/invalid profile with a valid token remains unresolved until /me.
    try {
        if (localStorage.getItem('user_token') === storedToken) {
            if (!token.value) localStorage.removeItem('user_token')
            if (!parsedUser && localStorage.getItem('user_profile') === storedUser) localStorage.removeItem('user_profile')
        }
    } catch { /* invalid hydration never becomes reactive authentication */ }
    const user = ref<any>(parsedUser)
    bindStorefrontAuthToken(token.value || null)
    // Includes authorized same-account token rotation from the 2FA view.
    watch(token, value => bindStorefrontAuthToken(value || null), { flush: 'sync' })
    const loading = ref(false)

    // 2FA 挑战中间状态（不持久化到 localStorage）
    const challengeToken = ref<string>('')
    const challengeExpiresAt = ref<string>('')

    const isAuthenticated = computed(() => !!token.value)

    // Only the currently intended credential operation may publish a token,
    // account or challenge. The HTTP client cannot distinguish two login
    // attempts that both started before any token changed.
    const activeOperations = new Set<symbol>()
    let credentialOwner: symbol | null = null
    const refreshLoading = () => { loading.value = activeOperations.size > 0 }
    const invalidateCredentialIntent = () => {
        if (credentialOwner !== null) activeOperations.delete(credentialOwner)
        credentialOwner = null
        refreshLoading()
    }
    const beginOperation = (credential = false) => {
        if (credential) invalidateCredentialIntent()
        const owner = Symbol()
        const storedAtDispatch = localStorage.getItem('user_token')
        activeOperations.add(owner)
        if (credential) credentialOwner = owner
        refreshLoading()
        return {
            assertCurrent: (checkStorage = true) => {
                if (!activeOperations.has(owner) || (credential && credentialOwner !== owner)
                    || (checkStorage && localStorage.getItem('user_token') !== storedAtDispatch)) {
                    throw Object.assign(new Error('登录操作已取消或被替换，请重新操作。'), { code: 'STALE_AUTH_INTENT' })
                }
            },
            finish: () => {
                activeOperations.delete(owner)
                if (credentialOwner === owner) credentialOwner = null
                refreshLoading()
            },
        }
    }
    const clearChallengeState = () => {
        challengeToken.value = ''
        challengeExpiresAt.value = ''
    }

    const setUser = (newUser: any) => {
        localStorage.setItem('user_profile', JSON.stringify(newUser))
        user.value = newUser
    }

    // Validate both halves before changing existing credentials or profile.
    const commitAuthReceipt = (data: unknown) => {
        if (!isRecord(data) || !validToken(data.token) || !validUser(data.user)
            || (data.requires_totp !== undefined && data.requires_totp !== false)) {
            throw invalidAuthReceipt()
        }
        const nextProfile = JSON.stringify(data.user)
        type StoredIdentity = { token: string | null; profile: string | null }
        const readPair = (): StoredIdentity => ({
            token: localStorage.getItem('user_token'),
            profile: localStorage.getItem('user_profile'),
        })
        const samePair = (a: StoredIdentity, b: StoredIdentity) => a.token === b.token && a.profile === b.profile
        const before = readPair()
        let expected = { ...before }
        const writeOwned = (field: keyof StoredIdentity, value: string | null) => {
            if (!samePair(readPair(), expected)) throw new Error('Stored account changed during persistence')
            if (expected[field] === value) return
            const key = field === 'token' ? 'user_token' : 'user_profile'
            if (value === null) localStorage.removeItem(key)
            else localStorage.setItem(key, value)
            expected = { ...expected, [field]: value }
        }
        try {
            // The legacy pair is not a transactional storage format. Remove
            // the old bearer before writing another profile; publish the new
            // bearer last, and only then expose reactive identity.
            writeOwned('token', null)
            writeOwned('profile', nextProfile)
            writeOwned('token', data.token)
            if (!samePair(readPair(), expected)) throw new Error('Stored account changed during persistence')
        } catch {
            let restored = false
            try {
                const observed = readPair()
                if (samePair(observed, before)) restored = true
                else if (samePair(observed, expected)) {
                    // Restore only the exact pair this attempt still owns.
                    // Never overwrite a different observed account in rollback.
                    writeOwned('token', null)
                    writeOwned('profile', before.profile)
                    writeOwned('token', before.token)
                    restored = samePair(readPair(), before)
                }
            } catch { /* no safe restore; keep local identity unresolved */ }
            if (!restored) {
                token.value = ''
                user.value = null
                clearChallengeState()
            }
            throw Object.assign(new Error('登录状态保存失败，请重试。'), { code: 'AUTH_STORAGE_UNAVAILABLE' })
        }
        user.value = null
        token.value = data.token
        user.value = data.user
    }

    const clearLocalAuth = () => {
        activeOperations.clear()
        credentialOwner = null
        refreshLoading()
        clearChallengeState()
        token.value = ''
        user.value = null
    }
    const clearAuth = () => {
        const ownedToken = token.value
        const ownedProfile = localStorage.getItem('user_profile')
        clearLocalAuth()
        // An old tab may log out before the asynchronous storage notification.
        // Never delete a newer session owned by another tab.
        if (ownedToken && localStorage.getItem('user_token') === ownedToken) {
            localStorage.removeItem('user_token')
            if (localStorage.getItem('user_token') === null && localStorage.getItem('user_profile') === ownedProfile) {
                localStorage.removeItem('user_profile')
            }
        }
    }

    const onExternalAuthChange = (event: StorageEvent) => {
        if (event.storageArea && event.storageArea !== localStorage) return
        if (event.key !== null && event.key !== 'user_token') return
        const stored = localStorage.getItem('user_token') || ''
        if (stored === token.value) return
        const wasAuthenticated = Boolean(token.value)
        // Do not adopt another tab's identity or edit its stored credentials.
        // Clear this view and require its own explicit authentication again.
        clearLocalAuth()
        if (wasAuthenticated && router.currentRoute.value.meta.requiresUserAuth) {
            void router.replace('/auth/login')
        }
    }
    if (typeof window !== 'undefined') {
        window.addEventListener('storage', onExternalAuthChange)
        onScopeDispose(() => window.removeEventListener('storage', onExternalAuthChange))
    }

    const sendVerifyCode = async (payload: any) => {
        const operation = beginOperation(false)
        try {
            await userAuthAPI.sendVerifyCode(payload)
            operation.assertCurrent()
            return true
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const register = async (payload: any) => {
        const operation = beginOperation(true)
        clearChallengeState()
        try {
            const response = await userAuthAPI.register(payload)
            operation.assertCurrent()
            const data = response.data.data
            if (!isRecord(data)) throw invalidAuthReceipt()
            // A registration receipt without a session may still be valid,
            // but its profile must never replace a different active account.
            if (data.token !== undefined && data.token !== null && data.token !== '') {
                commitAuthReceipt(data)
            }
            return true
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const clearChallenge = () => {
        invalidateCredentialIntent()
        clearChallengeState()
    }

    const login = async (payload: any) => {
        const operation = beginOperation(true)
        clearChallengeState()
        try {
            const response = await userAuthAPI.login(payload)
            operation.assertCurrent()
            return handleLoginResponse(response.data.data)
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const verify2FA = async (payload: { code?: string; recovery_code?: string }) => {
        if (!challengeToken.value) {
            throw new Error('challenge_token_missing')
        }
        const operation = beginOperation(true)
        try {
            const response = await userAuthAPI.verify2FA({
                challenge_token: challengeToken.value,
                ...payload,
            })
            operation.assertCurrent()
            commitAuthReceipt(response.data.data)
            clearChallengeState()
            return true
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const handleLoginResponse = (data: any): { requiresTotp: boolean } => {
        if (!isRecord(data)) throw invalidAuthReceipt()
        if (data.requires_totp === true) {
            if (!validToken(data.challenge_token) || typeof data.challenge_expires_at !== 'string'
                || !Number.isFinite(Date.parse(data.challenge_expires_at))) throw invalidAuthReceipt()
            challengeToken.value = data.challenge_token
            challengeExpiresAt.value = data.challenge_expires_at
            return { requiresTotp: true }
        }
        commitAuthReceipt(data)
        clearChallengeState()
        return { requiresTotp: false }
    }

    const telegramLogin = async (payload: any) => {
        const operation = beginOperation(true)
        clearChallengeState()
        try {
            const response = await userAuthAPI.telegramLogin(payload)
            operation.assertCurrent()
            return handleLoginResponse(response.data.data)
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const telegramOidcLogin = async (payload: { code: string; state: string }) => {
        const operation = beginOperation(true)
        clearChallengeState()
        try {
            const response = await userAuthAPI.telegramOidcCallback(payload)
            operation.assertCurrent()
            return handleLoginResponse(response.data.data)
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const telegramMiniAppLogin = async (initData: string) => {
        const operation = beginOperation(true)
        clearChallengeState()
        try {
            const response = await userAuthAPI.telegramMiniAppLogin({ init_data: initData })
            operation.assertCurrent()
            return handleLoginResponse(response.data.data)
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const forgotPassword = async (payload: any) => {
        const operation = beginOperation(false)
        try {
            await userAuthAPI.forgotPassword(payload)
            operation.assertCurrent()
            return true
        } catch (error) {
            operation.assertCurrent(false)
            throw error
        } finally {
            operation.finish()
        }
    }

    const syncUserProfile = (profile: {
        id?: number
        email?: string
        nickname?: string
        locale?: string
        email_verified_at?: string | null
        email_change_mode?: 'bind_only' | 'change_with_old_and_new'
        password_change_mode?: 'set_without_old' | 'change_with_old'
    }) => {
        if (!token.value || localStorage.getItem('user_token') !== token.value) {
            throw Object.assign(new Error('登录身份已变更，请重新操作。'), { code: 'STALE_AUTH_SCOPE' })
        }
        if (!isRecord(profile) || (profile.id !== undefined && !validUser(profile))) throw invalidAuthReceipt()
        const prior = validUser(user.value) ? user.value : null
        // /me may provide the verified identity after a legacy stale profile;
        // never inherit the previous identity's private fields on replacement.
        const sameIdentity = prior && (profile.id === undefined || String(profile.id) === String(prior.id))
        const nextUser = sameIdentity ? { ...prior, ...profile } : { ...profile }
        if (!validUser(nextUser)) throw invalidAuthReceipt()
        setUser(nextUser)
    }

    const logout = (redirect = '/auth/login') => {
        clearAuth()
        router.push(redirect)
    }

    return {
        token,
        user,
        loading,
        challengeToken,
        challengeExpiresAt,
        isAuthenticated,
        sendVerifyCode,
        register,
        login,
        verify2FA,
        clearChallenge,
        telegramLogin,
        telegramOidcLogin,
        telegramMiniAppLogin,
        forgotPassword,
        syncUserProfile,
        logout,
    }
})
