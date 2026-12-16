export type HistoryConversation = { id: string | number; [key: string]: unknown }
export function mergeHistoryConversations<T extends HistoryConversation>(existing?: T[], incoming?: T[]): T[]
