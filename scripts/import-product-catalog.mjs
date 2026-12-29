#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const SOURCE_ID_MAX = 160;
const MAX_RECORDS = 10000;
const MAX_MANIFEST_BYTES = 20 * 1024 * 1024;
const MAX_PAGE_SIZE = 100;

function fail(message) {
  throw new Error(message);
}

function nonEmptyString(value, label, max = 500) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    fail(`${label} must be a non-empty string (max ${max} characters)`);
  }
  return value.trim();
}

function localizedMap(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be a locale-to-string object`);
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > 20) fail(`${label} must contain 1..20 locales`);
  const result = {};
  for (const [locale, text] of entries) {
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale)) fail(`${label} has invalid locale: ${locale}`);
    result[locale] = nonEmptyString(text, `${label}.${locale}`, 20000);
  }
  return result;
}

function moneyString(value, label) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof raw !== 'string' || !/^\d{1,16}(?:\.\d{1,2})?$/.test(raw)) fail(`${label} must be a non-negative decimal with at most 2 fractional digits`);
  return raw;
}

function moneyCents(value, label) {
  const raw = moneyString(String(value), label);
  const [whole, fraction = ''] = raw.split('.');
  const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) fail(`${label} exceeds the API's safe decimal precision`);
  return cents;
}

function stableJSON(value) {
  if (Array.isArray(value)) return `[${value.map(stableJSON).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJSON(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function stringArray(value, label, maxItems = 50) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) fail(`${label} must be an array with at most ${maxItems} items`);
  return value.map((item, index) => nonEmptyString(item, `${label}[${index}]`, 2048));
}

export function validateManifest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('manifest must be a JSON object');
  if (input.version !== 1) fail('manifest.version must equal 1');
  const categories = input.categories ?? [];
  const products = input.products ?? [];
  if (!Array.isArray(categories) || !Array.isArray(products)) fail('categories and products must be arrays');
  if (categories.length + products.length > MAX_RECORDS) fail(`manifest exceeds ${MAX_RECORDS} total records`);

  const categorySources = new Set();
  const categorySlugs = new Set();
  const normalizedCategories = categories.map((item, index) => {
    const label = `categories[${index}]`;
    const sourceId = nonEmptyString(item?.source_id, `${label}.source_id`, SOURCE_ID_MAX);
    const slug = nonEmptyString(item?.slug, `${label}.slug`, 160);
    if (!SLUG_RE.test(slug)) fail(`${label}.slug is invalid`);
    if (categorySources.has(sourceId)) fail(`duplicate category source_id: ${sourceId}`);
    if (categorySlugs.has(slug)) fail(`duplicate category slug: ${slug}`);
    categorySources.add(sourceId);
    categorySlugs.add(slug);
    const parentSourceId = item.parent_source_id == null || item.parent_source_id === '' ? null : nonEmptyString(item.parent_source_id, `${label}.parent_source_id`, SOURCE_ID_MAX);
    return {
      source_id: sourceId,
      slug,
      name: localizedMap(item.name, `${label}.name`),
      parent_source_id: parentSourceId,
      icon: item.icon === undefined ? '' : nonEmptyString(item.icon, `${label}.icon`, 500),
      sort_order: Number.isSafeInteger(item.sort_order) ? item.sort_order : 0,
    };
  });
  const categoryBySource = new Map(normalizedCategories.map((item) => [item.source_id, item]));
  for (const category of normalizedCategories) {
    if (category.parent_source_id && !categoryBySource.has(category.parent_source_id)) {
      fail(`category ${category.slug} references unknown parent_source_id ${category.parent_source_id}`);
    }
    if (category.parent_source_id && categoryBySource.get(category.parent_source_id).parent_source_id) {
      fail(`category ${category.slug} has a nested parent; only two category levels are supported`);
    }
  }

  const productSources = new Set();
  const productSlugs = new Set();
  const normalizedProducts = products.map((item, index) => {
    const label = `products[${index}]`;
    const sourceId = nonEmptyString(item?.source_id, `${label}.source_id`, SOURCE_ID_MAX);
    const slug = nonEmptyString(item?.slug, `${label}.slug`, 160);
    if (!SLUG_RE.test(slug)) fail(`${label}.slug is invalid`);
    if (productSources.has(sourceId)) fail(`duplicate product source_id: ${sourceId}`);
    if (productSlugs.has(slug)) fail(`duplicate product slug: ${slug}`);
    productSources.add(sourceId);
    productSlugs.add(slug);
    const categorySourceId = nonEmptyString(item.category_source_id, `${label}.category_source_id`, SOURCE_ID_MAX);
    if (!categoryBySource.has(categorySourceId)) fail(`${label} references unknown category_source_id ${categorySourceId}`);
    const price = moneyString(item.price_amount, `${label}.price_amount`);
    if (moneyCents(price, `${label}.price_amount`) <= 0n) fail(`${label}.price_amount must be greater than zero`);
    if (item.is_active === true) fail(`${label}.is_active cannot be true; imported products must be reviewed and activated separately`);
    if (item.is_active !== undefined && typeof item.is_active !== 'boolean') fail(`${label}.is_active must be boolean`);
    const normalized = {
      source_id: sourceId,
      slug,
      category_source_id: categorySourceId,
      title: localizedMap(item.title, `${label}.title`),
      price_amount: price,
      cost_price_amount: moneyString(item.cost_price_amount ?? '0', `${label}.cost_price_amount`),
      description: item.description === undefined ? {} : localizedMap(item.description, `${label}.description`),
      content: item.content === undefined ? {} : localizedMap(item.content, `${label}.content`),
      instructions: item.instructions === undefined ? {} : localizedMap(item.instructions, `${label}.instructions`),
      seo_meta: item.seo_meta ?? {},
      images: stringArray(item.images, `${label}.images`),
      tags: stringArray(item.tags, `${label}.tags`),
      purchase_type: item.purchase_type === 'guest' ? 'guest' : 'member',
      fulfillment_type: 'manual',
      sort_order: Number.isSafeInteger(item.sort_order) ? item.sort_order : 0,
      is_active: false,
    };
    moneyCents(normalized.cost_price_amount, `${label}.cost_price_amount`);
    if (item.purchase_type !== undefined && !['guest', 'member'].includes(item.purchase_type)) fail(`${label}.purchase_type must be guest or member`);
    if (item.fulfillment_type !== undefined && item.fulfillment_type !== 'manual') fail(`${label}.fulfillment_type must be manual; SKU/secret inventory requires a separate migration`);
    if (item.seo_meta !== undefined && (!item.seo_meta || typeof item.seo_meta !== 'object' || Array.isArray(item.seo_meta))) fail(`${label}.seo_meta must be an object`);
    return normalized;
  });
  normalizedCategories.sort((left, right) => Number(Boolean(left.parent_source_id)) - Number(Boolean(right.parent_source_id)));
  return { version: 1, categories: normalizedCategories, products: normalizedProducts };
}

function unwrap(response, label) {
  if (!response || typeof response !== 'object' || response.status_code !== 0) {
    fail(`${label} failed: ${response?.msg || 'unexpected API response'}`);
  }
  return response.data;
}

async function apiRequest(base, token, pathname, options = {}, fetchImpl = fetch) {
  const url = new URL(pathname, `${base.replace(/\/+$/, '')}/`);
  const response = await fetchImpl(url, {
    ...options,
    // Admin credentials and mutation requests must never be replayed to a
    // redirect target. Require the configured API origin to answer directly.
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    signal: AbortSignal.timeout(20000),
  });
  let body;
  try { body = await response.json(); } catch { fail(`${options.method || 'GET'} ${pathname} returned non-JSON HTTP ${response.status}`); }
  if (!response.ok) fail(`${options.method || 'GET'} ${pathname} returned HTTP ${response.status}: ${body?.msg || 'request failed'}`);
  return body;
}

async function listProducts(base, token, fetchImpl) {
  const products = [];
  for (let page = 1; page <= 1000; page += 1) {
    const response = await apiRequest(base, token, `/api/v1/admin/products?page=${page}&page_size=${MAX_PAGE_SIZE}`, {}, fetchImpl);
    const rows = unwrap(response, `list products page ${page}`);
    if (!Array.isArray(rows)) fail('admin products API returned a non-array data field');
    products.push(...rows);
    const totalPage = Number(response.pagination?.total_page ?? 0);
    if (totalPage > 0 && page >= totalPage) return products;
    if (rows.length < MAX_PAGE_SIZE) return products;
  }
  fail('admin products pagination exceeded 1000 pages; refusing unbounded import');
}

function normalizedParentId(category, categoryIds) {
  return category.parent_source_id ? categoryIds.get(category.parent_source_id) : 0;
}

export async function runImport(manifest, { base, token, apply = false, fetchImpl = fetch, log = () => {} } = {}) {
  const data = validateManifest(manifest);
  if (!apply) {
    log(`DRY RUN: ${data.categories.length} categories, ${data.products.length} products validated; no API writes performed.`);
    return { mode: 'dry-run', categories: data.categories.length, products: data.products.length, createdCategories: 0, skippedCategories: 0, createdProducts: 0, skippedProducts: 0 };
  }
  if (!base) fail('KOSHOP_API_BASE is required for --apply (example: https://mall.example.com)');
  if (!token) fail('KOSHOP_ADMIN_TOKEN is required for --apply');
  const parsedBase = new URL(base);
  if (!['https:', 'http:'].includes(parsedBase.protocol) || parsedBase.username || parsedBase.password || parsedBase.search || parsedBase.hash || !['', '/'].includes(parsedBase.pathname)) fail('KOSHOP_API_BASE must be an HTTP(S) origin/base URL without credentials, query, or fragment');
  // The apply mode sends a privileged admin JWT. Never send it over cleartext
  // HTTP to a remote host; plain HTTP is reserved for isolated loopback tests.
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (parsedBase.protocol === 'http:' && !loopbackHosts.has(parsedBase.hostname)) {
    fail('KOSHOP_API_BASE must use HTTPS except for loopback development/test hosts');
  }

  // Complete every read and collision check before the first write. A stale or
  // conflicting product response must never leave newly-created categories behind.
  const existingCategories = unwrap(await apiRequest(base, token, '/api/v1/admin/categories', {}, fetchImpl), 'list categories');
  if (!Array.isArray(existingCategories)) fail('admin categories API returned a non-array data field');
  const categoryBySlug = new Map();
  for (const item of existingCategories) {
    if (!item || typeof item.slug !== 'string' || categoryBySlug.has(item.slug)) {
      fail('admin categories API returned missing or duplicate slugs; refusing import');
    }
    categoryBySlug.set(item.slug, item);
  }
  const categoryIds = new Map();
  for (const category of data.categories) {
    const existing = categoryBySlug.get(category.slug);
    if (!existing) continue;
    const parentId = normalizedParentId(category, categoryIds);
    if (parentId === undefined) fail(`cannot preflight existing category before its parent: ${category.slug}`);
    if (Number(existing.parent_id || 0) !== Number(parentId)) fail(`category slug collision with different parent: ${category.slug}`);
    if (stableJSON(existing.name) !== stableJSON(category.name)) fail(`category slug collision with different localized name: ${category.slug}`);
    if (!existing.id) fail(`existing category ${category.slug} has no ID; refusing import`);
    categoryIds.set(category.source_id, existing.id);
  }

  const existingProducts = await listProducts(base, token, fetchImpl);
  const productBySlug = new Map();
  for (const item of existingProducts) {
    if (!item || typeof item.slug !== 'string' || productBySlug.has(item.slug)) {
      fail('admin products API returned missing or duplicate slugs; refusing import');
    }
    productBySlug.set(item.slug, item);
  }
  for (const product of data.products) {
    const existing = productBySlug.get(product.slug);
    if (!existing) continue;
    const categoryId = categoryIds.get(product.category_source_id);
    if (categoryId === undefined) {
      fail(`product slug collision cannot be verified because category ${product.category_source_id} is not yet present: ${product.slug}`);
    }
    const samePrice = moneyCents(existing.price_amount, `existing product ${product.slug}.price_amount`) === moneyCents(product.price_amount, `manifest product ${product.slug}.price_amount`);
    if (Number(existing.category_id) !== Number(categoryId) || !samePrice || stableJSON(existing.title) !== stableJSON(product.title)) {
      fail(`product slug collision with different category/title/price: ${product.slug}; no overwrite performed`);
    }
  }

  let createdCategories = 0;
  let skippedCategories = 0;
  for (const category of data.categories) {
    const parentId = normalizedParentId(category, categoryIds);
    const existing = categoryBySlug.get(category.slug);
    if (existing) {
      skippedCategories += 1;
      log(`SKIP category ${category.slug} (already exists as id ${existing.id})`);
      continue;
    }
    const payload = { parent_id: parentId, slug: category.slug, name: category.name, icon: category.icon, sort_order: category.sort_order };
    const created = unwrap(await apiRequest(base, token, '/api/v1/admin/categories', { method: 'POST', body: JSON.stringify(payload) }, fetchImpl), `create category ${category.slug}`);
    if (!created || created.slug !== category.slug || !created.id) fail(`category ${category.slug} create response could not be verified`);
    categoryBySlug.set(category.slug, created);
    categoryIds.set(category.source_id, created.id);
    createdCategories += 1;
    log(`CREATE category ${category.slug} (id ${created.id})`);
  }

  let createdProducts = 0;
  let skippedProducts = 0;
  for (const product of data.products) {
    const categoryId = categoryIds.get(product.category_source_id);
    if (!categoryId) fail(`category ${product.category_source_id} was not resolved for product ${product.slug}`);
    const existing = productBySlug.get(product.slug);
    if (existing) {
      skippedProducts += 1;
      log(`SKIP product ${product.slug} (already exists as id ${existing.id})`);
      continue;
    }
    const payload = {
      category_id: Number(categoryId), slug: product.slug, title: product.title,
      description: product.description, content: product.content, instructions: product.instructions,
      seo_meta: product.seo_meta, price_amount: Number(product.price_amount),
      cost_price_amount: Number(product.cost_price_amount), images: product.images, tags: product.tags,
      purchase_type: product.purchase_type, fulfillment_type: product.fulfillment_type,
      manual_stock_total: 0, is_active: product.is_active, sort_order: product.sort_order,
      is_affiliate_enabled: false,
    };
    const created = unwrap(await apiRequest(base, token, '/api/v1/admin/products', { method: 'POST', body: JSON.stringify(payload) }, fetchImpl), `create product ${product.slug}`);
    if (!created || created.slug !== product.slug || !created.id || Number(created.category_id) !== Number(categoryId)) fail(`product ${product.slug} create response could not be verified`);
    productBySlug.set(product.slug, created);
    createdProducts += 1;
    log(`CREATE product ${product.slug} (id ${created.id}; active=${product.is_active}; stock=0)`);
  }
  return { mode: 'apply', categories: data.categories.length, products: data.products.length, createdCategories, skippedCategories, createdProducts, skippedProducts };
}

function usage() {
  return `Usage: node scripts/import-product-catalog.mjs <manifest.json> [--dry-run|--apply]\n\nDefault mode is dry-run. --apply creates missing categories/products only; it never updates or deletes existing records. Imported products default to inactive with zero manual stock.\n\nEnvironment for --apply:\n  KOSHOP_API_BASE=https://mall.example.com\n  KOSHOP_ADMIN_TOKEN=<admin JWT>\n\nManifest schema: { version: 1, categories: [{source_id,slug,name,parent_source_id?}], products: [{source_id,slug,category_source_id,title,price_amount,...}] }`;
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { console.log(usage()); return; }
  const unknownFlags = args.filter((arg) => arg.startsWith('--') && !['--apply', '--dry-run'].includes(arg));
  if (unknownFlags.length) fail(`unknown option(s): ${unknownFlags.join(', ')}`);
  const mode = args.includes('--apply') ? 'apply' : 'dry-run';
  if (args.includes('--apply') && args.includes('--dry-run')) fail('choose only one of --apply or --dry-run');
  const file = args.find((arg) => !arg.startsWith('--'));
  if (!file) fail(usage());
  const manifestPath = path.resolve(file);
  const manifestStat = await fs.stat(manifestPath);
  if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) fail(`manifest must be a regular file no larger than ${MAX_MANIFEST_BYTES} bytes`);
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  const result = await runImport(manifest, {
    base: process.env.KOSHOP_API_BASE,
    token: process.env.KOSHOP_ADMIN_TOKEN,
    apply: mode === 'apply',
    log: console.log,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv).catch((error) => { console.error(`Catalog import failed: ${error.message}`); process.exitCode = 1; });
}
