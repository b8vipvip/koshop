export interface ConversationListItem {
  id: string | number
  lastMessageTime?: number
  isPinned?: boolean
  [key: string]: any
}
export function mergeConversationItems<T extends ConversationListItem>(existing?: T[], fresh?: T[]): T[]
export function canLoadMoreConversations(options?: { availableTotal?: number; displayLimit?: number; truncated?: boolean; candidateLimit?: number }): boolean
export function isConversationScanLimited(options?: { availableTotal?: number; displayLimit?: number; truncated?: boolean; candidateLimit?: number }): boolean
