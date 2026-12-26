export interface AffiliatePendingWithdraw { requestId: string; fingerprint: string }
type WithdrawalCrypto = Pick<Crypto, 'subtle' | 'randomUUID'>
type WithdrawalPayload = { amount: string; channel: string; account: string }
export function validAffiliateWithdrawScope(value: unknown): value is string
export function canonicalAffiliateWithdrawAmount(raw: unknown): string | null
export function affiliateWithdrawReceiptMatches(receipt: unknown, requestId: string): boolean
export function affiliateWithdrawAbandonReceiptMatches(receipt: unknown, requestId: string): boolean
type AtomicWithdrawalOptions = { indexedDB?: IDBFactory | null; isCurrent?: () => boolean; signal?: AbortSignal; expectedRequestId?: string | null }
export function readAffiliateWithdrawPendingAtomic(storage: Pick<Storage,'getItem'|'setItem'>, scope: string, options?: AtomicWithdrawalOptions): Promise<AffiliatePendingWithdraw | null>
export function claimAffiliateWithdrawIdentityAtomic(storage: Pick<Storage,'getItem'|'setItem'>, cryptoApi: WithdrawalCrypto, scope: string, payload: WithdrawalPayload, options?: AtomicWithdrawalOptions): Promise<AffiliatePendingWithdraw>
export function completeAffiliateWithdrawIdentityAtomic(storage: Pick<Storage,'getItem'|'setItem'>, scope: string, requestId: string, options?: AtomicWithdrawalOptions): Promise<boolean>
