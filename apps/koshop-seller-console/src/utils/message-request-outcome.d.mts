export function isUncertainMessageRequest(input?: {
  timedOut?: boolean
  status?: number | null
  responseParsed?: boolean
  errorName?: string
}): boolean

export function uncertainMessageRequestText(action?: string): string
