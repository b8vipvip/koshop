export type RefundMode = 'manual' | 'wallet'
export interface PendingRefundIdentity {
  requestId: string
  fingerprint: string
  orderId: number
  mode: RefundMode
}
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type LockLike = { request<T>(name: string, callback: () => T | Promise<T>): Promise<T> }
type CryptoLike = Pick<Crypto, 'randomUUID' | 'subtle'>

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const validID = (id: number) => Number.isSafeInteger(id) && id > 0
const keyFor = (adminId: number, familyId: number) => {
  if (!validID(adminId) || !validID(familyId)) throw new Error('invalid_refund_scope')
  return `koshop.admin.refund.pending.v1:${adminId}:${familyId}`
}

export const readPendingRefund = (storage: StorageLike, adminId: number, familyId: number): PendingRefundIdentity | null => {
  const raw = storage.getItem(keyFor(adminId, familyId))
  if (raw === null) return null
  const value = JSON.parse(raw) as PendingRefundIdentity
  if (!value || !uuidPattern.test(value.requestId) || !/^[0-9a-f]{64}$/.test(value.fingerprint) ||
      !validID(value.orderId) || (value.mode !== 'manual' && value.mode !== 'wallet')) throw new Error('invalid_refund_scope')
  return value
}

export const reserveRefundIdentity = async (
  storage: StorageLike, locks: LockLike, cryptoImpl: CryptoLike,
  adminId: number, familyId: number, orderId: number, mode: RefundMode, amount: string, remark?: string,
): Promise<PendingRefundIdentity> => {
  if (!validID(orderId) || !cryptoImpl?.subtle || !cryptoImpl.randomUUID || !locks?.request) throw new Error('refund_identity_unavailable')
  const key = keyFor(adminId, familyId)
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([orderId, mode, amount.trim(), remark?.trim() || ''])))
  const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  return locks.request(key, () => {
    const prior = readPendingRefund(storage, adminId, familyId)
    if (prior) {
      if (prior.fingerprint !== fingerprint || prior.orderId !== orderId || prior.mode !== mode) throw new Error('refund_identity_pending')
      return prior
    }
    const requestId = cryptoImpl.randomUUID()
    if (!uuidPattern.test(requestId)) throw new Error('refund_identity_unavailable')
    const created = { requestId, fingerprint, orderId, mode }
    // Persist only opaque UUID and digest, never the amount, remark, token or
    // recipient details. Failure to persist must prevent the POST itself.
    storage.setItem(key, JSON.stringify(created))
    if (readPendingRefund(storage, adminId, familyId)?.requestId !== requestId) throw new Error('refund_identity_unavailable')
    return created
  })
}

export const completeRefundIdentity = async (
  storage: StorageLike, locks: LockLike, adminId: number, familyId: number, requestId: string,
): Promise<void> => {
  const key = keyFor(adminId, familyId)
  await locks.request(key, () => {
    if (readPendingRefund(storage, adminId, familyId)?.requestId === requestId) storage.removeItem(key)
  })
}
