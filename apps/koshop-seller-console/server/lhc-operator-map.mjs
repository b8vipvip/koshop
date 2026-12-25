const exactUsername = value => typeof value === 'string' ? value.trim() : ''

function positiveOperatorId(raw){
  // Configuration is authorization, not a coercion convenience. Arrays,
  // booleans, hexadecimal/scientific strings and noncanonical decimals
  // cannot silently become an existing operator's numeric identity.
  if (typeof raw !== 'number' && !(typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw))) return null
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function createLhcOperatorMap(raw = '') {
  const result = Object.create(null)
  if (String(raw).trim() === '') return Object.freeze(result)
  let parsed
  try { parsed = JSON.parse(String(raw)) }
  catch { throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP must be valid JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP must be a JSON object')
  }
  for (const [username, rawId] of Object.entries(parsed)) {
    // Dujiao Admin authentication uses exact database username equality.
    // Case-distinct admins can exist; never grant one the other's LHC mapping.
    const key = exactUsername(username)
    const id = positiveOperatorId(rawId)
    if (!key || id === null) throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP entries must map usernames to positive LHC operator IDs')
    if (Object.hasOwn(result, key)) throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP contains a duplicate exact username')
    result[key] = id
  }
  return Object.freeze(result)
}

export function resolveLhcOperatorId(map, username) {
  const key = exactUsername(username)
  if (!key || !map || !Object.hasOwn(map, key)) return null
  return positiveOperatorId(map[key])
}
