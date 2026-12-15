export function resolveChatAction(value) {
  switch (String(value ?? '').trim()) {
    case '商品':
    case '推荐商品':
      return 'products'
    case '订单':
    case '核对订单':
    case '订单卡片':
      return 'orders'
    case '相册':
    case '照片':
    case '拍照':
      return 'photo'
    case '短视频':
    case '视频':
      return 'video'
    default:
      return null
  }
}
