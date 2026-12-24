import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { memberLevelAPI, userOrderAPI, userProfileAPI } from '../api'
import type {
    ChangeEmailPayload,
    ChangeUserPasswordPayload,
    PublicMemberLevel,
    SendChangeEmailCodePayload,
    TelegramAuthPayload,
    TelegramBindingData,
    UpdateUserProfilePayload,
    UserLoginLogItem,
    UserProfileData,
} from '../api'
import { useUserAuthStore } from './userAuth'

interface PersonalOrderSummary {
    id: number
    order_no: string
    total_amount?: string
    currency?: string
    status?: string
    created_at?: string
}

const normalizeErrorMessage = (error: unknown, fallback: string) => {
    if (error instanceof Error && error.message.trim() !== '') {
        return error.message
    }
    return fallback
}

export const useUserProfileStore = defineStore('user-profile', () => {
    const userAuthStore = useUserAuthStore()

    const profile = ref<UserProfileData | null>(null)
    const recentOrders = ref<PersonalOrderSummary[]>([])
    const ordersTotal = ref(0)
    const recentLoginLogs = ref<UserLoginLogItem[]>([])
    const telegramBinding = ref<TelegramBindingData | null>(null)
    const memberLevels = ref<PublicMemberLevel[]>([])

    const loadingProfile = ref(false)
    const savingProfile = ref(false)
    const loadingOrders = ref(false)
    const loadingLoginLogs = ref(false)
    const loadingTelegramBinding = ref(false)
    const bindingTelegram = ref(false)
    const unbindingTelegram = ref(false)
    const sendingCode = ref(false)
    const changingEmail = ref(false)
    const changingPassword = ref(false)

    const profileError = ref('')
    const securityError = ref('')

    // Pinia stores outlive personal-center routes. Invalidate private cache
    // and work synchronously on auth transitions, even if a response already
    // passed the API client's dispatch-time token gate before the transition.
    let accountEpoch = 0
    const privateOwners = new Map<Ref<boolean>, symbol>()
    const privateFlags = [loadingProfile, savingProfile, loadingOrders, loadingLoginLogs,
        loadingTelegramBinding, bindingTelegram, unbindingTelegram, sendingCode, changingEmail, changingPassword]

    watch(() => userAuthStore.token, () => {
        accountEpoch++
        privateOwners.clear()
        profile.value = null
        recentOrders.value = []
        ordersTotal.value = 0
        recentLoginLogs.value = []
        telegramBinding.value = null
        profileError.value = ''
        securityError.value = ''
        for (const flag of privateFlags) flag.value = false
        // memberLevels is public catalog data, not account-owned.
    }, { flush: 'sync' })

    const beginPrivateOperation = (flag: Ref<boolean>) => {
        const token = userAuthStore.token
        if (!token) return null
        const epoch = accountEpoch
        const owner = Symbol()
        privateOwners.set(flag, owner)
        flag.value = true
        const isCurrent = () => epoch === accountEpoch && token === userAuthStore.token && privateOwners.get(flag) === owner
        return {
            isCurrent,
            finish: () => {
                if (!isCurrent()) return
                privateOwners.delete(flag)
                flag.value = false
            },
        }
    }

    const displayName = computed(() => {
        if (profile.value?.nickname && profile.value.nickname.trim() !== '') {
            return profile.value.nickname
        }
        return profile.value?.email || '-'
    })

    const currentLevel = computed(() => {
        const levelId = profile.value?.member_level_id
        if (!levelId || memberLevels.value.length === 0) return null
        return memberLevels.value.find((l) => l.id === levelId) || null
    })

    const nextLevel = computed(() => {
        const sorted = [...memberLevels.value].sort((a, b) => a.sort_order - b.sort_order)
        if (!currentLevel.value) {
            return sorted.length > 0 ? sorted[0] : null
        }
        const idx = sorted.findIndex((l) => l.id === currentLevel.value!.id)
        if (idx < 0 || idx >= sorted.length - 1) return null
        return sorted[idx + 1]
    })

    const upgradeProgress = computed(() => {
        const next = nextLevel.value
        if (!next) return null
        const recharged = Number(profile.value?.total_recharged || 0)
        const spent = Number(profile.value?.total_spent || 0)
        const rechargeThreshold = next.recharge_threshold
        const spendThreshold = next.spend_threshold
        return {
            rechargePercent: rechargeThreshold > 0 ? Math.min(100, (recharged / rechargeThreshold) * 100) : null,
            spendPercent: spendThreshold > 0 ? Math.min(100, (spent / spendThreshold) * 100) : null,
            recharged,
            spent,
            rechargeThreshold,
            spendThreshold,
        }
    })

    const loadMemberLevels = async () => {
        try {
            const response = await memberLevelAPI.list()
            memberLevels.value = Array.isArray(response.data.data) ? response.data.data : []
        } catch {
            memberLevels.value = []
        }
    }

    const clearProfileError = () => {
        profileError.value = ''
    }

    const clearSecurityError = () => {
        securityError.value = ''
    }

    const loadProfile = async () => {
        const operation = beginPrivateOperation(loadingProfile)
        if (!operation) return false
        clearProfileError()
        try {
            const response = await userProfileAPI.current()
            if (!operation.isCurrent()) return false
            const data = response.data.data
            profile.value = data
            userAuthStore.syncUserProfile(data)
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            profile.value = null
            profileError.value = normalizeErrorMessage(error, '加载个人资料失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const saveProfile = async (payload: UpdateUserProfilePayload) => {
        const operation = beginPrivateOperation(savingProfile)
        if (!operation) return false
        clearProfileError()
        try {
            const response = await userProfileAPI.updateProfile(payload)
            if (!operation.isCurrent()) return false
            const data = response.data.data
            profile.value = data
            userAuthStore.syncUserProfile(data)
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            profileError.value = normalizeErrorMessage(error, '保存个人资料失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const sendChangeEmailCode = async (payload: SendChangeEmailCodePayload) => {
        const operation = beginPrivateOperation(sendingCode)
        if (!operation) return false
        clearSecurityError()
        try {
            await userProfileAPI.sendChangeEmailCode(payload)
            if (!operation.isCurrent()) return false
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            securityError.value = normalizeErrorMessage(error, '发送验证码失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const changeEmail = async (payload: ChangeEmailPayload) => {
        const operation = beginPrivateOperation(changingEmail)
        if (!operation) return false
        clearSecurityError()
        try {
            const response = await userProfileAPI.changeEmail(payload)
            if (!operation.isCurrent()) return false
            const data = response.data.data
            profile.value = data
            userAuthStore.syncUserProfile(data)
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            securityError.value = normalizeErrorMessage(error, '更换邮箱失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const changePassword = async (payload: ChangeUserPasswordPayload) => {
        const operation = beginPrivateOperation(changingPassword)
        if (!operation) return false
        clearSecurityError()
        try {
            await userProfileAPI.changePassword(payload)
            if (!operation.isCurrent()) return false
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            securityError.value = normalizeErrorMessage(error, '修改密码失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const loadRecentOrders = async (limit = 5) => {
        const operation = beginPrivateOperation(loadingOrders)
        if (!operation) return false
        try {
            const response = await userOrderAPI.list({ page: 1, page_size: limit })
            if (!operation.isCurrent()) return false
            const data = response.data.data
            recentOrders.value = Array.isArray(data) ? (data as PersonalOrderSummary[]) : []
            ordersTotal.value = response.data.pagination?.total ?? recentOrders.value.length
            return true
        } catch {
            if (!operation.isCurrent()) return false
            recentOrders.value = []
            ordersTotal.value = 0
            return false
        } finally {
            operation.finish()
        }
    }


    const loadRecentLoginLogs = async (limit = 5) => {
        const operation = beginPrivateOperation(loadingLoginLogs)
        if (!operation) return false
        try {
            const response = await userProfileAPI.loginLogs({ page: 1, page_size: limit })
            if (!operation.isCurrent()) return false
            const data = response.data.data
            recentLoginLogs.value = Array.isArray(data) ? (data as UserLoginLogItem[]) : []
            return true
        } catch {
            if (!operation.isCurrent()) return false
            recentLoginLogs.value = []
            return false
        } finally {
            operation.finish()
        }
    }

    const loadTelegramBinding = async () => {
        const operation = beginPrivateOperation(loadingTelegramBinding)
        if (!operation) return false
        clearSecurityError()
        try {
            const response = await userProfileAPI.getTelegramBinding()
            if (!operation.isCurrent()) return false
            telegramBinding.value = response.data.data || { bound: false }
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            telegramBinding.value = null
            securityError.value = normalizeErrorMessage(error, '加载 Telegram 绑定信息失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const bindTelegram = async (payload: TelegramAuthPayload) => {
        const operation = beginPrivateOperation(bindingTelegram)
        if (!operation) return false
        clearSecurityError()
        try {
            const response = await userProfileAPI.bindTelegram(payload)
            if (!operation.isCurrent()) return false
            telegramBinding.value = response.data.data || { bound: true }
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            securityError.value = normalizeErrorMessage(error, '绑定 Telegram 失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const bindTelegramMiniApp = async (initData: string) => {
        const operation = beginPrivateOperation(bindingTelegram)
        if (!operation) return false
        clearSecurityError()
        try {
            const response = await userProfileAPI.bindTelegramMiniApp({ init_data: initData })
            if (!operation.isCurrent()) return false
            telegramBinding.value = response.data.data || { bound: true }
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            securityError.value = normalizeErrorMessage(error, '绑定 Telegram 失败')
            return false
        } finally {
            operation.finish()
        }
    }

    const unbindTelegram = async () => {
        const operation = beginPrivateOperation(unbindingTelegram)
        if (!operation) return false
        clearSecurityError()
        try {
            await userProfileAPI.unbindTelegram()
            if (!operation.isCurrent()) return false
            telegramBinding.value = { bound: false }
            return true
        } catch (error) {
            if (!operation.isCurrent()) return false
            securityError.value = normalizeErrorMessage(error, '解绑 Telegram 失败')
            return false
        } finally {
            operation.finish()
        }
    }

    return {
        profile,
        recentOrders,
        ordersTotal,
        recentLoginLogs,
        telegramBinding,
        memberLevels,
        currentLevel,
        nextLevel,
        upgradeProgress,
        loadingProfile,
        savingProfile,
        loadingOrders,
        loadingLoginLogs,
        loadingTelegramBinding,
        bindingTelegram,
        unbindingTelegram,
        sendingCode,
        changingEmail,
        changingPassword,
        profileError,
        securityError,
        displayName,
        clearProfileError,
        clearSecurityError,
        loadProfile,
        saveProfile,
        sendChangeEmailCode,
        changeEmail,
        changePassword,
        loadRecentOrders,
        loadMemberLevels,
        loadRecentLoginLogs,
        loadTelegramBinding,
        bindTelegram,
        bindTelegramMiniApp,
        unbindTelegram,
    }
})
