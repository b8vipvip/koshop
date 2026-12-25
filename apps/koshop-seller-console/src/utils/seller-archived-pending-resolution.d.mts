export type SellerArchivedCandidate={requestId:string;action:'text'|'card'|'media';messageId:string;scope:string}
export function captureSellerArchivedCandidate(record: unknown, data: unknown, scope: unknown): SellerArchivedCandidate | null
export function sameSellerArchivedCandidate(a: unknown,b: unknown): boolean
export function rememberSellerArchivedCandidate(candidates:Map<string,SellerArchivedCandidate>,candidate:SellerArchivedCandidate|null,limit?:number):boolean
export function releaseSellerArchivedPending(input:{
 candidate:SellerArchivedCandidate
 ownerScope:string
 isCurrent:()=>boolean
 hasPending:(candidate:SellerArchivedCandidate)=>boolean
 confirmReviewed:(candidate:SellerArchivedCandidate)=>boolean
 readStatus:(candidate:SellerArchivedCandidate)=>Promise<unknown>
 clearExact:(candidate:SellerArchivedCandidate)=>boolean
}):Promise<'unverified'|'stale'|'cancelled'|'released'|'cleanup_unconfirmed'|'unavailable'>

export function sellerArchivedPreviewQuery(candidate:SellerArchivedCandidate): URLSearchParams | null
export function sellerArchivedPreviewMessage(candidate:SellerArchivedCandidate,data:unknown): any | null
