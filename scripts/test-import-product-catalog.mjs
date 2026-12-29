import test from 'node:test';
import assert from 'node:assert/strict';
import { runImport, validateManifest } from './import-product-catalog.mjs';

const fixture = () => ({
  version: 1,
  categories: [
    { source_id: 'root-1', slug: 'digital', name: { 'zh-CN': '数字商品', en: 'Digital' } },
    { source_id: 'child-1', slug: 'membership', name: { 'zh-CN': '会员', en: 'Membership' }, parent_source_id: 'root-1' },
  ],
  products: [{
    source_id: 'old-100', slug: 'premium-month', category_source_id: 'child-1',
    title: { 'zh-CN': '高级会员月卡', en: 'Premium Monthly' }, price_amount: '19.90',
    images: ['https://cdn.example.test/premium.jpg'], tags: ['会员', '月卡'],
  }],
});

function response(data, extra = {}) {
  return new Response(JSON.stringify({ status_code: 0, msg: 'success', data, ...extra }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('validates category tree, product mapping and exact money', () => {
  const data = validateManifest(fixture());
  assert.equal(data.categories.length, 2);
  assert.equal(data.products[0].price_amount, '19.90');
  assert.equal(data.products[0].is_active, false);
});

test('normalizes categories parent-first even when the source export is reversed', () => {
  const input = fixture(); input.categories.reverse();
  const data = validateManifest(input);
  assert.deepEqual(data.categories.map((item) => item.source_id), ['root-1', 'child-1']);
});

test('dry-run performs no network calls and defaults product activation to off', async () => {
  const input = fixture(); delete input.products[0].is_active;
  let calls = 0;
  const result = await runImport(input, { fetchImpl: async () => { calls += 1; } });
  assert.equal(calls, 0);
  assert.equal(result.mode, 'dry-run');
  assert.equal(validateManifest(input).products[0].is_active, false);
});

test('rejects duplicate slugs, unknown categories, invalid prices, active imports and automatic inventory', () => {
  const duplicate = fixture(); duplicate.products.push({ ...duplicate.products[0], source_id: 'other' });
  assert.throws(() => validateManifest(duplicate), /duplicate product slug/);
  const missing = fixture(); missing.products[0].category_source_id = 'missing';
  assert.throws(() => validateManifest(missing), /unknown category_source_id/);
  const invalidPrice = fixture(); invalidPrice.products[0].price_amount = '0.001';
  assert.throws(() => validateManifest(invalidPrice), /at most 2 fractional digits/);
  const unsafePrice = fixture(); unsafePrice.products[0].price_amount = '99999999999999.99';
  assert.throws(() => validateManifest(unsafePrice), /safe decimal precision/);
  const deep = fixture(); deep.categories.push({ source_id: 'third', slug: 'deep', name: { en: 'Deep' }, parent_source_id: 'child-1' });
  assert.throws(() => validateManifest(deep), /only two category levels/);
  const active = fixture(); active.products[0].is_active = true;
  assert.throws(() => validateManifest(active), /must be reviewed and activated separately/);
  const auto = fixture(); auto.products[0].fulfillment_type = 'auto';
  assert.throws(() => validateManifest(auto), /SKU\/secret inventory requires a separate migration/);
});

test('apply creates categories parent-first and inactive, zero-stock products; repeat is idempotent', async () => {
  const state = { categories: [], products: [], calls: [] };
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || 'GET';
    state.calls.push({ path: `${parsed.pathname}${parsed.search}`, method, authorization: options.headers?.Authorization });
    if (parsed.pathname.endsWith('/admin/categories') && method === 'GET') return response(state.categories);
    if (parsed.pathname.endsWith('/admin/categories') && method === 'POST') {
      const body = JSON.parse(options.body);
      const created = { ...body, id: state.categories.length + 10 };
      state.categories.push(created); return response(created);
    }
    if (parsed.pathname.endsWith('/admin/products') && method === 'GET') return response(state.products, { pagination: { total_page: 1 } });
    if (parsed.pathname.endsWith('/admin/products') && method === 'POST') {
      const body = JSON.parse(options.body);
      const created = { ...body, id: state.products.length + 100 };
      state.products.push(created); return response(created);
    }
    throw new Error(`unexpected request ${method} ${parsed}`);
  };
  const first = await runImport(fixture(), { base: 'https://api.example.test', token: 'test-token', apply: true, fetchImpl });
  assert.deepEqual([first.createdCategories, first.createdProducts], [2, 1]);
  assert.equal(state.products[0].is_active, false);
  const second = await runImport(fixture(), { base: 'https://api.example.test', token: 'test-token', apply: true, fetchImpl });
  assert.deepEqual([second.skippedCategories, second.skippedProducts], [2, 1]);
  assert.equal(state.products.length, 1);
  assert.ok(state.calls.every((call) => call.authorization === 'Bearer test-token'));
  assert.equal(state.products[0].manual_stock_total, 0);
});

test('refuses conflicting existing category/product slugs without issuing writes', async () => {
  const input = fixture();
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/admin/categories')) return response([{ id: 10, slug: 'digital', parent_id: 0, name: { en: 'Not Digital' } }]);
    throw new Error('must stop before product lookup or writes');
  };
  await assert.rejects(runImport(input, { base: 'https://api.example.test', token: 'test-token', apply: true, fetchImpl }), /different localized name/);
});

test('requires explicit credentials only in apply mode and rejects credential-bearing API URLs', async () => {
  await assert.rejects(runImport(fixture(), { apply: true, base: 'https://api.example.test', token: '' }), /KOSHOP_ADMIN_TOKEN/);
  await assert.rejects(runImport(fixture(), { apply: true, base: 'https://user:pass@api.example.test', token: 'x' }), /without credentials/);
});

test('refuses cleartext HTTP for remote admin API hosts before sending credentials', async () => {
  let calls = 0;
  await assert.rejects(
    runImport({ version: 1, categories: [], products: [] }, {
      base: 'http://api.example.test', token: 'test-token', apply: true,
      fetchImpl: async () => { calls += 1; return response([]); },
    }),
    /must use HTTPS except for loopback/,
  );
  assert.equal(calls, 0);
});

test('allows HTTP only for explicit loopback development/test endpoints', async () => {
  let calls = 0;
  const result = await runImport({ version: 1, categories: [], products: [] }, {
    base: 'http://127.0.0.1:8080', token: 'test-token', apply: true,
    fetchImpl: async () => { calls += 1; return response([]); },
  });
  assert.equal(result.mode, 'apply');
  assert.equal(calls, 2);
});


test('preflights product slug conflicts before creating unrelated missing categories', async () => {
  const input = fixture();
  input.products[0].category_source_id = 'root-1';
  const state = { writes: 0 };
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || 'GET';
    if (parsed.pathname.endsWith('/admin/categories') && method === 'GET') {
      return response([{ id: 10, slug: 'digital', parent_id: 0, name: { 'zh-CN': '数字商品', en: 'Digital' } }]);
    }
    if (parsed.pathname.endsWith('/admin/products') && method === 'GET') {
      return response([{ id: 91, slug: 'premium-month', category_id: 10, title: { en: 'Different product' }, price_amount: '19.90' }], { pagination: { total_page: 1 } });
    }
    if (method === 'POST') state.writes += 1;
    throw new Error(`unexpected request ${method} ${parsed}`);
  };
  await assert.rejects(
    runImport(input, { base: 'https://api.example.test', token: 'test-token', apply: true, fetchImpl }),
    /product slug collision with different category\/title\/price/,
  );
  assert.equal(state.writes, 0);
});

test('completes all API reads before the first category write', async () => {
  const state = { writes: 0 };
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || 'GET';
    if (parsed.pathname.endsWith('/admin/categories') && method === 'GET') return response([]);
    if (parsed.pathname.endsWith('/admin/products') && method === 'GET') throw new Error('simulated product read outage');
    if (method === 'POST') state.writes += 1;
    throw new Error(`unexpected request ${method} ${parsed}`);
  };
  await assert.rejects(
    runImport(fixture(), { base: 'https://api.example.test', token: 'test-token', apply: true, fetchImpl }),
    /simulated product read outage/,
  );
  assert.equal(state.writes, 0);
});

test('rejects ambiguous duplicate slugs in the existing remote catalog before writes', async () => {
  const state = { writes: 0 };
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || 'GET';
    if (parsed.pathname.endsWith('/admin/categories') && method === 'GET') {
      return response([
        { id: 1, slug: 'digital', parent_id: 0, name: { 'zh-CN': '数字商品', en: 'Digital' } },
        { id: 2, slug: 'digital', parent_id: 0, name: { 'zh-CN': '数字商品', en: 'Digital' } },
      ]);
    }
    if (method === 'POST') state.writes += 1;
    throw new Error(`unexpected request ${method} ${parsed}`);
  };
  await assert.rejects(
    runImport(fixture(), { base: 'https://api.example.test', token: 'test-token', apply: true, fetchImpl }),
    /missing or duplicate slugs/,
  );
  assert.equal(state.writes, 0);
});


test('rejects API redirects instead of replaying privileged requests to another origin', async () => {
  let calls = 0;
  await assert.rejects(
    runImport({ version: 1, categories: [], products: [] }, {
      base: 'https://api.example.test', token: 'test-token', apply: true,
      fetchImpl: async (_url, options = {}) => {
        calls += 1;
        assert.equal(options.redirect, 'error');
        // Match the native fetch behavior when redirect mode is "error".
        throw new TypeError('fetch failed: redirect mode error');
      },
    }),
    /redirect mode error/,
  );
  assert.equal(calls, 1);
});
