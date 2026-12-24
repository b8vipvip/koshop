export type PublicChatKind = 'text' | 'card' | 'media'

export type PublicChatStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  & Partial<Pick<Storage, 'length' | 'key'>>

export type PendingPublicChatRequest = {
  key: string
  requestId: string
  signature?: string
  createdAt?: number
  kind?: PublicChatKind
}

export function publicChatPendingKey(chatId: number | string, kind: PublicChatKind, signature?: string): string
export function readPendingPublicChatRequest(
  storage: PublicChatStorage,
  chatId: number | string,
  kind: PublicChatKind,
  payload?: unknown,
  now?: number
): PendingPublicChatRequest | null
export function listPendingPublicChatRequests(
  storage: PublicChatStorage,
  chatId: number | string,
  now?: number,
  prune?: boolean
): Array<PendingPublicChatRequest & { kind: PublicChatKind }>
export function getPendingPublicChatRequest(
  storage: PublicChatStorage,
  chatId: number | string,
  kind: PublicChatKind,
  payload: unknown,
  createId: () => string,
  now?: number
): PendingPublicChatRequest
export function clearPendingPublicChatRequest(storage: PublicChatStorage, pending: Pick<PendingPublicChatRequest, 'key' | 'requestId'>): void

export type PublicChatPendingTransactionOptions = {
  indexedDB?: IDBFactory
  signal?: AbortSignal
  isCurrent?: () => boolean
  now?: () => number
}
export function getPendingPublicChatRequestAtomic(
  storage: PublicChatStorage,
  chatId: number | string,
  kind: PublicChatKind,
  payload: unknown,
  createId: () => string,
  options?: PublicChatPendingTransactionOptions
): Promise<PendingPublicChatRequest>
export function clearPendingPublicChatRequestAtomic(
  storage: PublicChatStorage,
  chatId: number | string,
  pending: Pick<PendingPublicChatRequest, 'key' | 'requestId'>,
  options?: PublicChatPendingTransactionOptions
): Promise<void>
export function listPendingPublicChatRequestsAtomic(
  storage: PublicChatStorage,
  chatId: number | string,
  options?: PublicChatPendingTransactionOptions
): Promise<Array<PendingPublicChatRequest & { kind: PublicChatKind }>>
