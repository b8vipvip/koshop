export interface ConversationListItem {
  id: string | number
  lastMessageTime?: number
  isPinned?: boolean
  [key: string]: any
}
export function mergeConversationItems<T extends ConversationListItem>(existing?: T[], fresh?: T[]): T[]
export function canLoadMoreConversations(options?: { availableTotal?: number; displayLimit?: number; truncated?: boolean; candidateLimit?: number }): boolean
export function isConversationScanLimited(options?: { availableTotal?: number; displayLimit?: number; truncated?: boolean; candidateLimit?: number }): boolean
export interface ConversationRefreshOptions { background?: boolean; displayLimit?: number; tab?: string; filter?: string; keyword?: string; now?: number; lastExpandedAt?: number }
export function conversationRefreshPlan(options?: ConversationRefreshOptions): { pageSize: number; poll: boolean; expanded: boolean } | null
export function isConversationSnapshotItem(item: unknown): boolean
export function validateLiveConversationPage(data: unknown, plan: {pageSize:number;poll:boolean}): {items:ConversationListItem[];pageSize:number;availableTotal:number;candidateLimit:number;truncated:boolean} | null
