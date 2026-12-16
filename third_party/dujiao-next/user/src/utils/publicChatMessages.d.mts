export type PublicChatMessage = { id: string | number; [key: string]: unknown }
export function mergePublicChatMessages<T extends PublicChatMessage>(existing?: T[], incoming?: T[]): T[]
export function latestPublicChatMessageId(messages?: Array<{ id?: string | number | null }>): number
