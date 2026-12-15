export function createConversationLoader(fetchImpl = (...args) => fetch(...args)) {
  let activeRequest

  async function load(chatId) {
    if (!chatId) return null
    if (activeRequest?.chatId === chatId) return null

    activeRequest?.controller.abort()
    const request = { chatId, controller: new AbortController() }
    activeRequest = request
    const options = { signal: request.controller.signal }

    try {
      const [conversationResponse, messagesResponse] = await Promise.all([
        fetchImpl(`/api/koshop-seller/messages/conversations/${encodeURIComponent(chatId)}`, options),
        fetchImpl(`/api/koshop-seller/messages/conversations/${encodeURIComponent(chatId)}/messages?limit=50`, options),
      ])
      const [conversationData, messagesData] = await Promise.all([
        conversationResponse.json(),
        messagesResponse.json(),
      ])

      if (activeRequest !== request || request.controller.signal.aborted) return null
      if (!conversationResponse.ok || !messagesResponse.ok) {
        throw new Error(messagesData.message || conversationData.message || '消息加载失败')
      }

      return {
        chatId,
        conversation: conversationData.conversation || {},
        messages: messagesData.items || [],
        messagePagination: messagesData.pagination || {},
      }
    } catch (error) {
      if (activeRequest !== request || request.controller.signal.aborted) return null
      throw error
    } finally {
      if (activeRequest === request) activeRequest = undefined
    }
  }

  function cancel() {
    const request = activeRequest
    activeRequest = undefined
    request?.controller.abort()
  }

  return { load, cancel }
}
