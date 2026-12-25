type PendingRecord = { action: 'text' | 'media' | 'card'; requestId: string; fingerprint?: string }
export function createSellerPendingStatusSweep(now?: () => number): {
  begin(view: string, background?: boolean): null | {
    select(records: PendingRecord[]): PendingRecord[]
    advance(record: PendingRecord): void
    rememberArchived(record: PendingRecord): void
    remaining(): number
    finish(): void
  }
}
