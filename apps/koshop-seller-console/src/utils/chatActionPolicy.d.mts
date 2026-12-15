export type SupportedChatAction = 'products' | 'orders' | 'photo' | 'video'
export function resolveChatAction(value: string | null | undefined): SupportedChatAction | null
