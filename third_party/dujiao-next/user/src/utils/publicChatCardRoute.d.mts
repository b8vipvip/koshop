type ChatOrderRoute = { name: 'order-detail' | 'guest-order-detail'; params: { order_no: string } }
type ChatProductRoute = { name: 'product-detail'; params: { slug: string } }
export function publicChatOrderRoute(card: unknown, authenticated: boolean): ChatOrderRoute | null
export function publicChatProductRoute(value: unknown, storefrontOrigin: string): ChatProductRoute | null
