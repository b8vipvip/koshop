import {bindSellerVerifiedPendingRequests} from './message-request-outcome.mjs'
export type VerifiedSellerPendingOwner = {
  scope: string
  requests: ReturnType<typeof bindSellerVerifiedPendingRequests>
}
export function createSellerVerifiedPendingIdentity(
  isCurrent: () => boolean,
  fetcher?: typeof fetch,
  storage?: Storage | null,
  tabScope?: string,
): {
  current(): VerifiedSellerPendingOwner | undefined
  get(): Promise<VerifiedSellerPendingOwner>
  rejectResponse(response: Response, owner: VerifiedSellerPendingOwner): boolean
}
