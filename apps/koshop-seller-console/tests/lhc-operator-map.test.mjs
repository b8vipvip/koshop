import test from 'node:test';
import assert from 'node:assert/strict';
import { createLhcOperatorMap, resolveLhcOperatorId } from '../server/lhc-operator-map.mjs';

test('maps exact Dujiao usernames to positive LHC operator IDs', () => {
  const map = createLhcOperatorMap('{"sellerA":12,"manager":3}');
  assert.equal(resolveLhcOperatorId(map, 'sellerA'), 12);
  assert.equal(resolveLhcOperatorId(map, 'SELLERA'), null);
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


test('case-distinct authenticated accounts do not share or overwrite operator identity',()=>{
 const map=createLhcOperatorMap('{"SellerA":12,"sellera":18}')
 assert.equal(resolveLhcOperatorId(map,'SellerA'),12)
 assert.equal(resolveLhcOperatorId(map,'sellera'),18)
 assert.equal(resolveLhcOperatorId(map,'SELLERA'),null)
 assert.throws(()=>createLhcOperatorMap('{"seller":12," seller ":18}'),/duplicate/)
})
test('coercible noncanonical operator identifiers fail closed',()=>{
 for(const raw of [true,[12],"0x10","1e2"," 12 ","012",{},null]){
   assert.throws(()=>createLhcOperatorMap(JSON.stringify({seller:raw})),/positive LHC operator IDs/)
 }
 assert.equal(resolveLhcOperatorId(createLhcOperatorMap('{"seller":"12"}'),'seller'),12)
})
