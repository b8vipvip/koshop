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
