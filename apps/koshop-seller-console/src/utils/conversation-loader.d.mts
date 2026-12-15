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
  fetchImpl?: typeof fetch
): ConversationLoader
