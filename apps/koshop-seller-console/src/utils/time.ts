const beijingDateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour12: false,
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

export function formatBeijingDateTime(value: string | number | Date): string {
  // LHC message labels arrive already formatted in Asia/Shanghai as m-d H:i.
  // Parsing that label as a Date would use the device's local timezone.
  if (typeof value === 'string' && /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]) ([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)) {
    return value.replace('-', '/')
  }
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? String(value ?? '') : beijingDateTime.format(date)
}
