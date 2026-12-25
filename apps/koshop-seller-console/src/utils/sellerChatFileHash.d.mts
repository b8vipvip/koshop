export function assertSellerSourceFile(file: Blob): void
export function assertSellerPreparedFile(file: Blob, type: 'image' | 'video'): void
export function sha256SellerChatFile(file: Blob, parent?: AbortSignal): Promise<string>
