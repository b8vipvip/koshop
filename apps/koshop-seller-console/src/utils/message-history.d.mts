export interface ChatMessageRecord {
  id: number | string
  [key: string]: any
}
export function mergeMessages<T extends ChatMessageRecord>(existing?: T[], incoming?: T[]): T[]
export function latestMessageId(items?: ChatMessageRecord[]): number
