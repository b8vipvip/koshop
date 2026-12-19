export type PublicChatStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type PendingPublicChatRequest = {
  key: string
  requestId: string
  signature?: string
  createdAt?: number
}

export function publicChatPendingKey(chatId: number | string, kind: 'text' | 'card' | 'media'): string
export function readPendingPublicChatRequest(storage: PublicChatStorage, chatId: number | string, kind: 'text' | 'card' | 'media'): PendingPublicChatRequest | null
export function getPendingPublicChatRequest(
  storage: PublicChatStorage,
  chatId: number | string,
  kind: 'text' | 'card' | 'media',
  payload: unknown,
  createId: () => string,
  now?: number
): PendingPublicChatRequest
export function clearPendingPublicChatRequest(storage: PublicChatStorage, key: string): void
