export interface AffiliatePendingWithdraw { requestId: string; fingerprint: string }
type WithdrawalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type WithdrawalLocks = Pick<LockManager, 'request'>
type WithdrawalCrypto = Pick<Crypto, 'subtle' | 'randomUUID'>
type WithdrawalPayload = { amount: string; channel: string; account: string }
export function validAffiliateWithdrawScope(value: unknown): value is string
export function canonicalAffiliateWithdrawAmount(raw: unknown): string | null
export function readAffiliateWithdrawPending(storage: WithdrawalStorage, scope: string): AffiliatePendingWithdraw | null
export function claimAffiliateWithdrawIdentity(storage: WithdrawalStorage, locks: WithdrawalLocks, cryptoApi: WithdrawalCrypto, scope: string, payload: WithdrawalPayload, isCurrent?: () => boolean): Promise<AffiliatePendingWithdraw>
export function completeAffiliateWithdrawIdentity(storage: WithdrawalStorage, locks: WithdrawalLocks, scope: string, requestId: string): Promise<boolean>
export function affiliateWithdrawReceiptMatches(receipt: unknown, requestId: string): boolean
export function affiliateWithdrawAbandonReceiptMatches(receipt: unknown, requestId: string): boolean
