import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { userAuthAPI } from '../api'

export const useUserAuthStore = defineStore('user-auth', () => {
    const router = useRouter()

    const token = ref<string>(localStorage.getItem('user_token') || '')
    const storedUser = localStorage.getItem('user_profile')
    let parsedUser = null
    try {
        if (storedUser && storedUser !== 'undefined') {
            parsedUser = JSON.parse(storedUser)
        }
    } catch (e) {
        console.error('Failed to parse user profile from localStorage', e)
        localStorage.removeItem('user_profile')
    }
    const user = ref<any>(parsedUser)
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
        activeOperations.add(owner)
        if (credential) credentialOwner = owner
        refreshLoading()
        return {
            assertCurrent: () => {
                if (!activeOperations.has(owner) || (credential && credentialOwner !== owner)) {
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

    const setToken = (newToken: string) => {
        token.value = newToken
        localStorage.setItem('user_token', newToken)
    }

    const setUser = (newUser: any) => {
        user.value = newUser
        localStorage.setItem('user_profile', JSON.stringify(newUser))
    }

    const clearAuth = () => {
        activeOperations.clear()
        credentialOwner = null
        refreshLoading()
        clearChallengeState()
        token.value = ''
        user.value = null
        localStorage.removeItem('user_token')
        localStorage.removeItem('user_profile')
    }

    const sendVerifyCode = async (payload: any) => {
        const operation = beginOperation(false)
        try {
            await userAuthAPI.sendVerifyCode(payload)
            operation.assertCurrent()
            return true
        } catch (error) {
            operation.assertCurrent()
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
            const { token: accessToken, user: userData } = response.data.data
            if (accessToken) {
                setToken(accessToken)
            }
            if (userData) {
                setUser(userData)
            }
            return true
        } catch (error) {
            operation.assertCurrent()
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
            operation.assertCurrent()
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
            const data = response.data.data || {}
            const { token: accessToken, user: userData } = data
            setToken(accessToken)
            setUser(userData)
            clearChallengeState()
            return true
        } catch (error) {
            operation.assertCurrent()
            throw error
        } finally {
            operation.finish()
        }
    }

    const handleLoginResponse = (data: any): { requiresTotp: boolean } => {
        if (data?.requires_totp) {
            challengeToken.value = data.challenge_token || ''
            challengeExpiresAt.value = data.challenge_expires_at || ''
            return { requiresTotp: true }
        }
        clearChallengeState()
        const { token: accessToken, user: userData } = data || {}
        setToken(accessToken)
        setUser(userData)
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
            operation.assertCurrent()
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
            operation.assertCurrent()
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
            operation.assertCurrent()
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
            operation.assertCurrent()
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
        const nextUser = { ...(user.value || {}), ...profile }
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
