import { api, userApi } from './client'
import type { AffiliateWithdrawApplyPayload } from './types'

export const affiliateAPI = {
    trackClick: (data: { affiliate_code: string; visitor_key?: string; landing_path?: string; referrer?: string }) =>
        api.post('/public/affiliate/click', data),
    open: () => userApi.post('/affiliate/open'),
    dashboard: () => userApi.get('/affiliate/dashboard'),
    commissions: (params?: any) => userApi.get('/affiliate/commissions', { params }),
    withdraws: (params?: any) => userApi.get('/affiliate/withdraws', { params }),
    withdrawReceipt: (requestId: string) => userApi.get('/affiliate/withdraws', { params: { request_id: requestId } }),
    abandonWithdraw: (requestId: string) => userApi.post('/affiliate/withdraws/abandon', { request_id: requestId }),
    applyWithdraw: (data: AffiliateWithdrawApplyPayload) =>
        userApi.post('/affiliate/withdraws', data),
}
