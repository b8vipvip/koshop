export type SellerPendingTabClaim = Readonly<{scope:string;epoch:number}>
export type SellerPendingTabLease = {
 current(): SellerPendingTabClaim | undefined
 ensure(): Promise<SellerPendingTabClaim>
 release(): void
}
export function createSellerPendingTabLease(readScope:(allowCreate:boolean)=>string|undefined, locks?: LockManager, timeoutMs?:number):SellerPendingTabLease
export function getSellerDocumentTabLease(readScope:(allowCreate:boolean)=>string|undefined):SellerPendingTabLease
