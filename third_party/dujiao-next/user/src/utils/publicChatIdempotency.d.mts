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
  now?: number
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
