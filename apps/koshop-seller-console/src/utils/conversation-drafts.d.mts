export function getConversationDraft(
  drafts: Map<string, string> | undefined,
  chatId: string | number | null | undefined,
): string

export function setConversationDraft(
  drafts: Map<string, string> | undefined,
  chatId: string | number | null | undefined,
  value?: string | null,
): Map<string, string>


// Browser-local draft persistence is deliberately bounded and short-lived.
export function loadConversationDrafts(
  storage?: { getItem(key: string): string | null; removeItem?(key: string): void } | null,
  scope?: string,
): Map<string, string>

export function persistConversationDrafts(
  drafts?: Map<string, string>,
  storage?: { setItem(key: string, value: string): void } | null,
  scope?: string,
): boolean


export function validVerifiedDraftScope(scope: unknown): scope is string
export function loadVerifiedConversationDrafts(scope: unknown, storage?: { getItem(key:string):string|null } | null): Map<string,string>
export function persistVerifiedConversationDrafts(drafts: Map<string,string>,scope: unknown,storage?: { setItem(key:string,value:string):void } | null): boolean
export function hasUnverifiedConversationDrafts(username: string, storage?: { getItem(key:string):string|null } | null): boolean
