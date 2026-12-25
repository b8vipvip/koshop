export function getOrCreateIdempotencyKey(
  chatId: string | number,
  action: 'text' | 'media' | 'card',
  payload: unknown,
  storage?: Storage | null,
  now?: number,
  makeId?: () => string,
): string

export function clearIdempotencyKey(
  chatId: string | number,
  action: 'text' | 'media' | 'card',
  payload: unknown,
  requestId: string,
  storage?: Storage | null,
): boolean

export function isUncertainMessageRequest(input?: {
  timedOut?: boolean
  status?: number | null
  responseParsed?: boolean
  errorName?: string
}): boolean

export function uncertainMessageRequestText(action?: string): string

export function listPendingIdempotencyKeys(
  chatId: string | number,
  storage?: Storage | null,
  now?: number,
): Array<{ action: 'text' | 'media' | 'card'; requestId: string; fingerprint?: string }>

export function clearIdempotencyKeyByRequestId(
  chatId: string | number,
  action: 'text' | 'media' | 'card',
  requestId: string,
  storage?: Storage | null,
): boolean

export function bindSellerPendingRequests(
  account: unknown,
  isCurrent: () => boolean,
  storage?: Storage | null,
  tabScope?: string,
): {
  getOrCreateIdempotencyKey(chatId: string | number, action: 'text' | 'media' | 'card', payload: unknown, now?: number, makeId?: () => string): string
  clearIdempotencyKey(chatId: string | number, action: 'text' | 'media' | 'card', payload: unknown, requestId: string): boolean
  listPendingIdempotencyKeys(chatId: string | number, now?: number): Array<{ action: 'text' | 'media' | 'card'; requestId: string; fingerprint?: string }>
  clearIdempotencyKeyByRequestId(chatId: string | number, action: 'text' | 'media' | 'card', requestId: string): boolean
}

export function bindSellerVerifiedPendingRequests(
  stableScope: unknown,
  isCurrent: () => boolean,
  storage?: Storage | null,
  tabScope?: string,
  canClear?: () => boolean,
): Omit<ReturnType<typeof bindSellerPendingRequests>,'getOrCreateIdempotencyKey'|'clearIdempotencyKey'> & {
  getOrCreateIdempotencyKey(chatId: string | number, action: 'text' | 'media' | 'card', payload: unknown, now?: number, makeId?: () => string, isOperationCurrent?: () => boolean, parentSignal?: AbortSignal): Promise<string>
  clearIdempotencyKey(chatId: string | number, action: 'text' | 'media' | 'card', payload: unknown, requestId: string): Promise<boolean>
}

export function recordSellerCleanupResult(state: { ids: Set<string>; overflow: boolean }, requestId: string, cleared: boolean | undefined): void

export function getSellerPendingTabScope(allowCreate?: true): string
export function getSellerPendingTabScope(allowCreate: boolean): string | undefined
