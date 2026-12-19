import test from 'node:test';
import assert from 'node:assert/strict';
import { createLhcOperatorMap, resolveLhcOperatorId } from '../server/lhc-operator-map.mjs';

test('maps Dujiao usernames case-insensitively to positive LHC operator IDs', () => {
  const map = createLhcOperatorMap('{"sellerA":12,"manager":3}');
  assert.equal(resolveLhcOperatorId(map, 'SELLERA'), 12);
  assert.equal(resolveLhcOperatorId(map, ' manager '), 3);
});

test('unknown usernames never inherit a default or another operator', () => {
  const map = createLhcOperatorMap('{"sellerA":12}');
  assert.equal(resolveLhcOperatorId(map, 'sellerB'), null);
  assert.equal(resolveLhcOperatorId(map, ''), null);
});

test('invalid or unsafe operator mappings fail closed', () => {
  assert.throws(() => createLhcOperatorMap('{bad json}'), /valid JSON/);
  assert.throws(() => createLhcOperatorMap('[]'), /JSON object/);
  assert.throws(() => createLhcOperatorMap('{"seller":0}'), /positive LHC operator IDs/);
  assert.throws(() => createLhcOperatorMap('{"seller":"1 OR 1=1"}'), /positive LHC operator IDs/);
});
