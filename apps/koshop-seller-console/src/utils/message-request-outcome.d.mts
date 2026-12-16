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
