export function rememberTelegramOidcIntent(storage: Storage, rawUrl: unknown, kind: 'login' | 'bind', account: string, redirect: unknown, now?: number): string
export function consumeTelegramOidcIntent(storage: Storage, state: unknown, account: string, now?: number): { kind: 'login' | 'bind'; redirect: string } | null
