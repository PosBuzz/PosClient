# Handoff: product publishing and store management (D-093)

Temporary note for whoever continues this work. Delete it in the final commit.

Branch `feat/online-store-publishing` (from `origin/feat/online-store` 8559022b), worktree
`.claude/worktrees/online-store-publishing`. Do not push it into `feat/online-store` until everything below is green.
Never touch `staging` or `main`, any server, DNS or Cloudflare. No PRs, no attribution lines.

## Done (committed)
Backend:
- Migration `20261201170000_variant_web_prices` (optional website price per variant) used by catalogue, price sort and quote.
- `/consumer/store/products` (list, detail, save, publish, unpublish), `/consumer/store/collections`, `/consumer/store/site`
  (draft, revision check), `/versions` and restore, `/media`; upload purpose `store_media`; stricter section settings schema.
- Slugs with collapsed redirects (`store-slug.ts` from dc9ee865, `store-web.ts`); tags hidden on the web by default.
- INV-14W guards: category delete (409), product update with no category (400), data import keeps the category.
- Default roles Store Manager, Store Editor, Order Handler (`store-roles.ts`); settings answer lists branches.
- Integration tests `test/integration/store-publishing.int-spec.ts` (BE-SPUB-*) and `store-site.int-spec.ts` (BE-SITE-*).

## Remaining
1. Run and fix: the two new int specs, then the whole `npm run test:int`, `npm run test:e2e`, `npm test`.
2. `UPDATE_COVERAGE=1` for `test/service-coverage/service-methods.json`; `UPDATE_CONTRACTS=1` for `contracts/routes.json`
   (review the diff); add `variant_web_prices` to INV-16 in `test/helpers/invariants.ts`; check tenancy/permission e2e.
3. Consumer screens: menu "Online Store", products list and product page, collections, theme tabs
   (home, header, menu, look, about, footer, chat, SEO; save draft, publish, versions), settings (status, delivery, COD,
   hold expiry, online branch). Tests `[CO-OS-*]`, each page directory needs a page test.
4. Storefront: confirm it renders what the tabs write (keys listed in D-092); tests `[SF-*]` if needed.
5. Hands-on QA with own throwaway database and unusual ports, screenshots (1280 and 390) kept out of git.
6. D-093 in `docs/SYSTEM.md`, PLAN.md Step 5 row, `storefront-api.md` (website price); delete this file.
7. GitNexus detect_changes, merge latest `origin/feat/online-store`, merge into `feat/online-store`, push.

## Unverified so far
Typecheck and lint were clean before the tests were added. Backend unit tests failed only on the expected inventory and
snapshot updates (snapshot and upload-purpose test since updated). The new integration tests have not yet passed a full run.

## Decisions to record in D-093
- Website price is an override in its own table; changing it needs `online_store.publish`.
- A plan without `online_store.products` has no cap on published products.
- Store Manager and Order Handler also get `sales` (Online Orders needs it): owner to confirm.
- Tags start hidden on the website; categories start visible.
- Web fields of a published product are live on save (no per-product draft). No preview token.
- GitNexus: `provisionStore` is HIGH impact (its behaviour was not changed); `enforceEntitlements` MEDIUM (now also
  creates and restores the default roles).
