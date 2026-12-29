# Product catalog import runbook

This runbook is for importing a **verified, newly supplied catalog export** into the Koshop production API. The retired `shop.cn12.vip` domain is not a source or dependency. Do not attempt to recover data from it.

## Required source data

Prepare a JSON manifest with:
- `version: 1`.
- Stable, unique `source_id` and `slug` for every category and product.
- Localized `name` for categories and localized `title` for products.
- A category mapping for every product.
- A positive decimal `price_amount`; optional cost, localized descriptions/content/instructions, SEO metadata, image URLs and tags.

Only two category levels are supported. Product `fulfillment_type` must be `manual`; automatic SKU/secret inventory requires a separate migration. Do not invent products, prices, images, stock, or source identifiers to make an import pass.

## Safety behavior

`scripts/import-product-catalog.mjs` defaults to dry-run. Apply mode:
- requires an HTTPS API origin and an administrator JWT;
- rejects redirects for every API request;
- reads categories and all product pages and checks slug/field conflicts before the first write;
- creates missing categories and products only; it never updates or deletes existing records;
- imports products inactive, with zero manual stock and affiliate disabled;
- aborts on ambiguous existing records, source duplicates, API read errors, or conflicts.

A successful import does **not** activate products or add stock. Review product content, images, price, fulfillment and stock separately in the admin UI before activation.

## Procedure

1. Obtain a current export from an authorized, trusted source. Preserve the original file and record its source and export date.
2. Validate the manifest locally and keep the original immutable.
3. On a secured operator host, configure the production API origin and a short-lived admin JWT through a secret manager or protected environment. Never put the JWT in the manifest, shell history, issue, logs, or source control.
4. Run a dry-run first:

   ```sh
   node scripts/import-product-catalog.mjs /secure/path/catalog.json --dry-run
   ```

5. Review the full dry-run output and independently verify counts, category hierarchy, prices, slugs and source provenance. Take and integrity-check a production database backup before any apply.
6. Apply only after an authorized operator explicitly approves the exact manifest and counts:

   ```sh
   KOSHOP_API_BASE=https://mall.numbot.cn \
   KOSHOP_ADMIN_TOKEN="$KOSHOP_ADMIN_TOKEN" \
   node scripts/import-product-catalog.mjs /secure/path/catalog.json --apply
   ```

7. Verify created records through the admin API/UI, then separately review and activate products and configure stock/fulfillment. Keep the backup and import log (without credentials) for rollback/audit.

## Current production boundary

A healthy HTTP response from the four site roots does not prove catalog readiness. If the production categories/products APIs return zero records, report that accurately and wait for a verified source manifest. Do not create sample business data in production as a substitute for the real catalog.
