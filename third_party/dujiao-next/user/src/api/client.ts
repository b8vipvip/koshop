import i18n from '../i18n'

export const t = (key: string, params?: Record<string, any>) =>
    (params ? i18n.global.t(key, params) : i18n.global.t(key)) as string

export interface ApiResponse<T = any> {
    status_code: number
    msg: string
    data: T
    pagination?: {
        page: number
        page_size: number
        total: number
        total_page: number
    }
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || ''
const API_PREFIX = '/api/v1'

interface RequestOptions {
    params?: Record<string, any>
    headers?: Record<string, string>
    blob?: boolean
    silentBusinessError?: boolean
    [key: string]: any
}

function buildUrl(base: string, path: string, params?: Record<string, any>): string {
    const url = `${base}${path}`
    if (!params) return url
    const searchParams = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
            searchParams.append(key, String(value))
        }
    }
    const qs = searchParams.toString()
    return qs ? `${url}?${qs}` : url
}

function getLocale(): string {
    return (i18n.global.locale as any).value || i18n.global.locale || ''
}

function getHttpErrorMessage(status: number): string {
    switch (status) {
        case 401: return t('common.api.unauthorized')
        case 403: return t('common.api.forbidden')
        case 404: return t('common.api.notFound')
        case 500: return t('common.api.serverError')
        case 502: return t('common.api.badGateway')
        case 503: return t('common.api.serviceUnavailable')
        default: return t('common.api.requestFailedStatus', { status })
    }
}

// A denial from a credential/challenge flow is not proof that a previously
// issued buyer session is invalid. Keep the exception exact and complete.
const authFlowEndpoints = new Set([
    '/auth/send-verify-code',
    '/auth/login', '/auth/login/verify-2fa', '/auth/register',
    '/auth/telegram/login', '/auth/telegram/miniapp/login',
    '/auth/telegram/oidc/start', '/auth/telegram/oidc/callback',
    '/auth/forgot-password',
])
const isAuthEndpoint = (path: string) => authFlowEndpoints.has(path)

// localStorage is shared between tabs, but a rendered view owns its local
// authenticated scope. Never silently use a different tab's new bearer.
let boundStorefrontToken: string | null | undefined
let storefrontAuthEpoch = 0
export const bindStorefrontAuthToken = (token: string | null) => {
    const next = token || null
    if (boundStorefrontToken !== next) {
        boundStorefrontToken = next
        storefrontAuthEpoch++
    }
}

function createClient(injectAuth: boolean) {
    const baseURL = `${API_BASE_URL}${API_PREFIX}`
    const timeout = 10000

    async function request(method: string, path: string, bodyOrOptions?: any, options?: RequestOptions): Promise<{ data: any }> {
        let body: any = undefined
        let opts: RequestOptions = {}

        if (method === 'GET' || method === 'DELETE') {
            opts = bodyOrOptions || {}
        } else {
            body = bodyOrOptions
            opts = options || {}
        }

        const url = buildUrl(baseURL, path, opts.params)
        const headers: Record<string, string> = { ...opts.headers }

        const locale = getLocale()
        if (locale) {
            headers['X-Lang'] = locale
        }

        const storageToken = injectAuth ? localStorage.getItem('user_token') || null : null
        const authFlow = injectAuth && isAuthEndpoint(path)
        if (injectAuth && !authFlow && boundStorefrontToken === undefined) bindStorefrontAuthToken(storageToken)
        const epoch = storefrontAuthEpoch
        const assertCurrentAuthScope = () => {
            if (injectAuth && ((localStorage.getItem('user_token') || null) !== storageToken
                || storefrontAuthEpoch !== epoch
                || (!authFlow && boundStorefrontToken !== storageToken))) {
                throw Object.assign(new Error(t('common.api.unauthorized')), { code: 'STALE_AUTH_SCOPE' })
            }
        }
        // Credential flows authenticate via their explicit request, never the
        // unrelated account bearer inherited from storage.
        assertCurrentAuthScope()
        if (authFlow) {
            for (const key of Object.keys(headers)) if (key.toLowerCase() === 'authorization') delete headers[key]
        } else if (storageToken) {
            headers['Authorization'] = `Bearer ${storageToken}`
        }

        if (body !== undefined && !(body instanceof FormData)) {
            headers['Content-Type'] = 'application/json'
        }

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeout)

        const networkFailure = (error?: unknown) => {
            const message = t('common.api.networkError')
            console.error(controller.signal.aborted || (error as Error | undefined)?.name === 'AbortError'
                ? 'Request Timeout:' : 'Network Error:', message)
            return new Error(message)
        }

        // Fetch resolves after headers; retain the same end-to-end deadline
        // until the JSON/blob completes or the request fails on any path.
        try {
            let response: Response
            try {
                response = await fetch(url, {
                    method,
                    headers,
                    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
                    signal: controller.signal,
                })
            } catch (err: any) {
                assertCurrentAuthScope()
                throw networkFailure(err)
            }

            // A late response belongs only to the token that dispatched it.
            // Reject before interpreting denial or handing private data to views,
            // and recheck after the asynchronous response-body read.
            try {
                assertCurrentAuthScope()
            } catch (error) {
                void response.body?.cancel().catch(() => {})
                throw error
            }

            // Blob response
            if (opts.blob) {
                if (!response.ok) {
                    void response.body?.cancel().catch(() => {})
                    const message = getHttpErrorMessage(response.status)
                    console.error('HTTP Error:', message)
                    return Promise.reject(new Error(message))
                }
                let blob: Blob
                try {
                    blob = await response.blob()
                } catch (error) {
                    assertCurrentAuthScope()
                    throw networkFailure(error)
                }
                assertCurrentAuthScope()
                if (controller.signal.aborted) throw networkFailure()
                return { data: blob }
            }

            // Parse JSON
            let data: ApiResponse
            try {
                data = await response.json()
            } catch {
                assertCurrentAuthScope()
                if (!response.ok) {
                    const status = response.status
                    const message = getHttpErrorMessage(status)
                    if (status === 401) {
                        if (injectAuth && !isAuthEndpoint(path)) {
                            localStorage.removeItem('user_token')
                            localStorage.removeItem('user_profile')
                            window.location.href = '/auth/login'
                        }
                    }
                    console.error('HTTP Error:', message)
                    return Promise.reject(new Error(message))
                }
                if (controller.signal.aborted) throw networkFailure()
                console.error('API Error: No response data')
                return Promise.reject(new Error(t('common.api.responseMissing')))
            }

            assertCurrentAuthScope()

            if (response.ok && controller.signal.aborted) throw networkFailure()

            // HTTP error with JSON body
            if (!response.ok) {
                const status = response.status
                const message = data?.msg || getHttpErrorMessage(status)
                if (status === 401 && injectAuth && !isAuthEndpoint(path)) {
                    localStorage.removeItem('user_token')
                    localStorage.removeItem('user_profile')
                    window.location.href = '/auth/login'
                }
                console.error('HTTP Error:', message)
                return Promise.reject(new Error(message))
            }

            // A successful HTTP transport is not a successful API envelope.
            // Preserve the legacy object without status_code, but reject
            // scalars, arrays and malformed explicit business status values.
            if (!data || typeof data !== 'object' || Array.isArray(data)
                || (data.status_code !== undefined && !Number.isSafeInteger(data.status_code))) {
                console.error('API Error: Invalid response envelope')
                return Promise.reject(new Error(t('common.api.responseMissing')))
            }

            // Business error check
            if (typeof data.status_code !== 'undefined' && data.status_code !== 0) {
                if (data.status_code === 401 && injectAuth && !isAuthEndpoint(path)) {
                    localStorage.removeItem('user_token')
                    localStorage.removeItem('user_profile')
                    window.location.href = '/auth/login'
                    return Promise.reject(new Error(t('common.api.unauthorized')))
                }
                const fallbackMessage = t('common.api.requestFailed')
                const errorMessage = data.msg || fallbackMessage
                const silentBusinessError = Boolean(opts.silentBusinessError)
                if (!silentBusinessError) {
                    console.error('API Error:', errorMessage)
                }
                const businessError = new Error(errorMessage) as Error & { silentBusinessError?: boolean }
                businessError.silentBusinessError = silentBusinessError
                return Promise.reject(businessError)
            }

            return { data }
        } finally {
            clearTimeout(timer)
        }
    }

    return {
        get: (path: string, options?: RequestOptions) => request('GET', path, options),
        post: (path: string, body?: any, options?: RequestOptions) => request('POST', path, body, options),
        put: (path: string, body?: any, options?: RequestOptions) => request('PUT', path, body, options),
        patch: (path: string, body?: any, options?: RequestOptions) => request('PATCH', path, body, options),
        delete: (path: string, options?: RequestOptions) => request('DELETE', path, options),
    }
}

const api = createClient(false)
const userApi = createClient(true)

export { api, userApi }
export default api
