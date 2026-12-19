export function createLhcOperatorMap(raw = '') {
  if (String(raw).trim() === '') return Object.freeze({});
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP must be a JSON object');
  }
  const result = {};
  for (const [username, rawId] of Object.entries(parsed)) {
    const key = String(username).trim().toLowerCase();
    const id = Number(rawId);
    if (!key || !Number.isSafeInteger(id) || id <= 0) {
      throw new TypeError('KOSHOP_SELLER_OPERATOR_MAP entries must map usernames to positive LHC operator IDs');
    }
    result[key] = id;
  }
  return Object.freeze(result);
}

export function resolveLhcOperatorId(map, username) {
  const key = String(username || '').trim().toLowerCase();
  if (!key || !map || !Object.prototype.hasOwnProperty.call(map, key)) return null;
  const id = Number(map[key]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
