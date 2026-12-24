export interface ConversationLoadResult {
  chatId: string
  conversation: Record<string, unknown>
  messages: any[]
  messagePagination: Record<string, unknown>
}

export interface ConversationLoader {
  load(chatId: string): Promise<ConversationLoadResult | null>
  cancel(): void
}

export function createConversationLoader(
  fetchImpl?: typeof fetch,
  options?: {timeoutMs?: number}
): ConversationLoader

export function validateSellerMessagePage(data: unknown,options?: {mode?: 'latest'|'older'|'newer';limit?: number;cursor?: number}): {items: any[]; pagination: Record<string,unknown>}

export function isSellerConversationReadDenied(status: unknown): boolean
