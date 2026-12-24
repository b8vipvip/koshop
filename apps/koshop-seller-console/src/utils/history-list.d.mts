export type HistoryConversation = { id: string | number; [key: string]: unknown }
export function mergeHistoryConversations<T extends HistoryConversation>(existing?: T[], incoming?: T[]): T[]
export interface VerifiedHistoryPage { items: HistoryConversation[]; hasMore: boolean; truncated: boolean; nextBeforeId: number }
export function validateHistoryPage(data: unknown, beforeId?: number | string): VerifiedHistoryPage | null
