export function getConversationDraft(
  drafts: Record<string, string> | null | undefined,
  chatId: string | number | null | undefined,
): string

export function setConversationDraft(
  drafts: Record<string, string> | null | undefined,
  chatId: string | number | null | undefined,
  value?: string | null,
): Record<string, string>


// Browser-local draft persistence is deliberately bounded and short-lived.
export function loadConversationDrafts(
  storage?: { getItem(key: string): string | null; removeItem?(key: string): void } | null,
  scope?: string,
): Record<string, string>

export function persistConversationDrafts(
  drafts?: Record<string, string> | null,
  storage?: { setItem(key: string, value: string): void } | null,
  scope?: string,
): boolean
