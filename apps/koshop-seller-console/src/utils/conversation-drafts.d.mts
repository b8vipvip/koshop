export function getConversationDraft(
  drafts: Record<string, string> | null | undefined,
  chatId: string | number | null | undefined,
): string

export function setConversationDraft(
  drafts: Record<string, string> | null | undefined,
  chatId: string | number | null | undefined,
  value?: string | null,
): Record<string, string>
