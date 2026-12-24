// Quick replies are exported as a bounded JSON library. At worst each
// UTF-16 code unit in an ID or content is represented by a six-byte JSON
// escape. 500 * (2000 + 128) * 6 plus field/envelope overhead fits 7 MiB.
export const QUICK_REPLIES_MAX_ITEMS = 500
export const QUICK_REPLIES_MAX_CONTENT_LENGTH = 2000
export const QUICK_REPLIES_MAX_ID_LENGTH = 128
export const QUICK_REPLIES_IMPORT_MAX_BYTES = 7 * 1024 * 1024
