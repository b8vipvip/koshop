# Safe product catalog import

This importer prepares a controlled path for restoring an authoritative legacy catalog after a real export is supplied. It does not synthesize production records and it does not import users, orders, payment credentials, SKU/card secrets, or inventory secrets.

## Input manifest

Use UTF-8 JSON with `version: 1`, `categories`, and `products`. Each category requires a stable `source_id`, unique target `slug`, and localized `name` map. `parent_source_id` is optional; the target supports a root category and one child level. Each product requires a stable `source_id`, unique target `slug`, `category_source_id`, localized `title`, and positive `price_amount` with at most two decimal places. Optional description/content/instructions are locale maps; images and tags are string arrays. Auto-fulfillment/SKU products are rejected for a separate, audited stock/secret migration.

Example:

```json
{
  "version": 1,
  "categories": [
    { "source_id": "legacy-cat-1", "slug": "digital-goods", "name": { "zh-CN": "数字商品", "en": "Digital goods" } },
    { "source_id": "legacy-cat-2", "slug": "memberships", "name": { "zh-CN": "会员", "en": "Memberships" }, "parent_source_id": "legacy-cat-1" }
  ],
  "products": [
    {
      "source_id": "legacy-product-100",
      "slug": "premium-monthly",
      "category_source_id": "legacy-cat-2",
      "title": { "zh-CN": "高级会员月卡", "en": "Premium monthly" },
      "price_amount": "19.90",
      "images": ["https://cdn.example.test/premium.jpg"],
      "tags": ["membership"]
    }
  ]
}
```

The example is documentation only, not production data.

## Execution

1. Export categories and product metadata from the authoritative legacy source. Keep the original export read-only and calculate its SHA-256.
2. Map legacy identifiers to stable `source_id` values; do not infer category/product relationships from display names.
3. Run `node scripts/import-product-catalog.mjs /secure/path/catalog.json` first. This validates the manifest without network calls or writes.
4. Review validation output and source export. Confirm the target domain and category mapping.
5. For an approved import, set `KOSHOP_API_BASE` to the API origin and `KOSHOP_ADMIN_TOKEN` in the process environment, then run with `--apply`.
6. The importer creates missing categories parent-first and missing products through authenticated admin APIs. Existing records are skipped only when slug, category, localized title/name, and price match. A collision with different core data stops the run; it never updates or deletes existing records.
7. Imported products are always created **inactive** and with **zero manual stock** (the manifest cannot activate a product). They require a separate human review before activation and inventory setup. Existing product status/stock is never modified. Auto-fulfillment, SKU/card-secret inventory, and live activation are deliberately out of scope.
8. Re-run the same manifest to resume safely after an interrupted run; created matching records are skipped.

## Safety boundaries

- `--dry-run` is the default; `--apply` is mandatory for writes.
- No API token is accepted from the manifest or command-line arguments; only `KOSHOP_ADMIN_TOKEN` environment variable is read and its value is never printed.
- The API base must be an HTTP(S) origin (no embedded credentials, query, fragment, or path prefix).
- The tool only calls category/product list and create endpoints. It never calls update, delete, batch-status, order, payment, user, or inventory-secret endpoints.
- Category/product creation is not one database transaction across the API. If a run stops partway, rerun the same manifest; verified existing records are skipped.
- This importer cannot recover missing source data. If the legacy host/database/export is unavailable, stop and request a verified export or restored read-only source access.
