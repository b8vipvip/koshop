export function publicChatRetryWarningPrefix(scope: string): string
export function listPublicChatRetryWarnings(storage: Storage, scope: string): string[]
export function recordPublicChatRetryWarning(storage: Storage, scope: string, marker: string): string
export function clearObservedPublicChatRetryWarnings(storage: Storage, scope: string, keys: string[]): void
