export type PublicChatMessage = { id: string | number; [key: string]: unknown }
export function mergePublicChatMessages<T extends PublicChatMessage>(existing?: T[], incoming?: T[]): T[]
export function latestPublicChatMessageId(messages?: Array<{ id?: string | number | null }>): number

export function validatePublicChatPage(data: unknown,options?: {mode?: 'latest'|'older'|'newer';limit?: number;cursor?: number}): {items:any[];hasOlder:boolean;hasMore:boolean;nextCursor:number;nextOlderCursor:number|null}
