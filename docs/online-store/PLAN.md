# PosBuzz Online Store, Payments, Messaging & Campaigns: implementation plan

Version 9 · 29 Nov 2026 · Draft for the PosBuzz team

> **Domains superseded (D-139, 2026-12-14).** Wherever this plan says `posbuzz.com` or `posbuzz.com`, read **`posbuzz.com`** for production (shops at `<shop>.posbuzz.com`, Cloudflare proxied, SSL Full, Universal SSL covers one level) and **`posbuzz.duckdns.org`** for staging (`<shop>.posbuzz.duckdns.org`, DuckDNS, Let's Encrypt wildcard by DNS-01). Email is sent from `store@posbuzz.com` through the verified Resend domain `posbuzz.com` (sending on `send.posbuzz.com`), not `mail.posbuzz.com`. Nothing needs to be bought. Install steps: `docs/OPERATIONS.md` 8.4.

v2 added the decisions, the Online Store as a plan feature with its own permissions, and the payment gateways. v3 adds the scalability architecture, email via Resend with two-step login, SMS reselling through MiMSMS, campaigns and automations, the digital invoice, and the Release 1 scope. v4 records the owner's answers: storefront domain `posbuzz.com`, enterprise plan gets everything, dynamic plans and SMS pricing, offline top-up, code first with deployment at the end, gateway order bKash then SSLCommerz (§27). v5 records the owner's answers to the remaining questions (§27.4): stock is deducted at Out for delivery, there is no SMS overdraft, users switch their own two-step login, there is no campaign approval step, and campaign hours are chosen by the shop. v6: the branch is assigned at confirmation, all online orders follow the hold-then-deduct rule, web orders are numbered with a `W-` prefix, and Meta ad-spend import and the Meta app are dropped (§27.7). v7: online orders sell from a dedicated **Online branch** instead of a branch picked at confirmation (§27.9). Decided on 29 Nov, 17:48. v8: online orders count as sales from **Confirmed**; delivery-later stays as it is and is exclusive with online orders; online orders must use the Online branch; collisions between the two flows are listed (§27.10). v9: the owner asked for no collisions, so the recommended answers are adopted and the no-collision guarantees are spelled out (§27.12).
Based on: the Flamingo E-commerce Module developer doc (v1.0) and menu demo, the PosClient codebase (`staging` branch, read on 29 Nov 2026), and current Cloudflare and Next.js documentation.

**Status (2 Dec 2026):** all code work of this plan is built on branch `feat/online-store`, including permission dependencies (D-130), default-role healing (D-131) and email automations (D-132); see `docs/SYSTEM.md` section 5. Open: the owner's release checklist (`RELEASE-CHECKLIST.md`), real-merchant gateway pilots, refund-aware reports (D-134), the price of email.

---

## 0. Summary

**Release 1** of this plan adds five things to PosBuzz:

1. **Online Store.** Each shop gets its own website, on a free subdomain of our storefront domain or on its own domain. It is run from a new menu in the POS app, with no separate admin. Web orders become existing PosBuzz online orders (§3–§11).
2. **Payments.** Every listed gateway and wallet, on each shop's own merchant account: SSLCommerz, bKash, Nagad, EPS, aamarPay, ShurjoPay, PayStation, PortWallet, Walletmix, plus cash on delivery and manual bKash/Nagad (§13).
3. **Email and two-step login.** Email goes through Resend. The first use is a login code for super-admins and shop Admins: on by default for them, off by default for other users, and switchable per user (§21).
4. **SMS reselling.** PosBuzz buys SMS from MiMSMS. Super-admin credits each shop, and shops send masked and non-masked SMS from the sender IDs we assign (§22).
5. **Campaigns and automations.** One-time, scheduled-period, recurring and trigger-based messages (for example "30 days after last purchase", birthdays). Also, a **digital invoice by SMS** after every sale, as a shop setting (§23–§24).

**How it fits together**
- **One backend.** One NestJS backend, a new **worker** container, Redis-backed queues, and one Next.js storefront app for all shops.
- **Built to scale.** Everything is designed for horizontal scale (§20).
- **Plan-gated.** Each area is a **plan feature with its own permission group**, and not every plan gets them (§8).
- **Timeline.** Release 1 is about **33–41 developer-weeks**, roughly 3.5–4.5 months with 3 developers (§25).
- **Early wins.** Two-step login and the digital invoice can ship early.

**Decided on 29 Nov**
- the owner provides the storefront domain;
- web orders hold stock until confirmed;
- Cloudflare for SaaS is approved;
- each shop uses its own gateway accounts;
- all gateways and wallets are in Release 1;
- email and SMS are in Release 1;
- MiMSMS is the SMS provider;
- Resend is the email provider;
- two-step login defaults as above.

Owner answers and the code-first delivery order are in §27. Remaining open questions are in §26.

## 1. Goals and scope

### Goals
1. **One place to run the shop.** The shop counter and the web shop are run from the same POS app.
2. **No-code website changes.** A non-technical owner can change their website without a developer: pictures, text, menu, colours, products, delivery fees, offers.
3. **Every setting works end to end.** A setting is only done when it has an admin screen, saved data and a visible effect on the public site. The Flamingo doc's section 10 checklist is the model for this.
4. **Multi-tenant from day one.** Every table, cache key, file and domain is scoped to a shop. One shop can never see or affect another shop's data.
5. **Safe by default.** The server calculates prices, permissions are checked on the server, changes are audited, and secrets are never returned to the browser.

### In scope (all phases)
- **Website app:** a multi-tenant storefront app (Next.js), with subdomain and custom-domain hosting.
- **POS menus:** the Online Store menu in the POS app, with four sub-menus (Storefront, SEO & Google, Marketing & Ads, Settings & Integrations).
- **Catalogue:** web publishing of POS products, plus categories, tags, pictures, size charts and product SEO.
- **Checkout and orders:** cart and checkout with cash on delivery, manual bKash/Nagad (transaction ID), and online gateways on each shop's own merchant account (SSLCommerz, bKash, Nagad, EPS, aamarPay, ShurjoPay, PayStation, PortWallet, Walletmix). Order tracking. Web orders feed into existing Online Orders.
- **Promotions:** promo codes and offers, building on the existing `promotions` table.
- **SEO and marketing:** per-shop SEO, sitemap and structured data, Meta Pixel with server-side events (Conversions API), Google Analytics (GA4), and ad-spend reporting.
- **Super-admin:** plan gating, and domain oversight in the existing super-admin console (`admin/`).

### Out of scope for v1
- **Customer accounts with passwords.** v1 is guest checkout using a phone number. One-time-code login comes later.
- **Marketplace features.** No marketplace across shops and no shared cart.
- **A theme marketplace.** v1 has one theme with options; more theme presets come later.

---

## 2. What PosBuzz already has (and we reuse)

| Need | Already in PosBuzz | Reuse |
|---|---|---|
| Tenant | `consumers` table, `consumer_id` on every tenant table | Each shop is a Consumer. The Online Store hangs off it. |
| Shop subdomain | `consumers.subdomain` (unique) and `*.posbuzz.xyz`, which loads the POS app for that shop | The POS keeps it. The website needs a separate namespace (§4.2). |
| Login, roles, permissions | JWT in HttpOnly cookies, `roles` / `permissions` / `role_permissions`, `RequirePermission` in the POS app | New permission keys only. Same login. |
| Plan gating | `plans`, `plan_permissions` | Sell the Online Store as a plan feature or add-on. |
| Products | `products`, `product_variants` (price, SKU, barcode, one image), `categories`, `brands`, `tags`, `tag_on_products` | Add web-only fields beside them. Don't duplicate products. |
| Stock | `inventory_batches` per branch, with `reserved_quantity`, and the "sellable" stock rule (D-077) | The website shows sellable stock of the shop's fulfilment branch or branches. |
| Online orders | `sales.is_online_order`, `online_order_status` (`PENDING → … → DELIVERED / CANCELLED / RETURNED`), delivery partners ledger, COD amount/fee (D-076) | Website checkout creates exactly these. Staff use the existing screens. |
| Customers | `customers`, unique on (`consumer_id`, `phone`) | Checkout finds or creates the customer by phone. |
| Promotions | `promotions` (percent/amount, dates, usage limits, min purchase, per-customer limits, branch-specific, auto-apply) | Add a `code` field and a web channel flag. No new promo engine. |
| Images | Cloudinary (originals stored once, variants by URL transformation: `cloudinary-image.util.ts`, `brand-image.ts`) | Use Cloudinary transformations for responsive images (`f_auto,q_auto,w_…,c_fill,g_auto`). This replaces Flamingo's "generate 480/800/1200/1600 WebP" pipeline. |
| Marketing site | `portfolio/` (Next.js 15.5, CMS content from `backend/src/portfolio`) | Copy its patterns (fetching from the API, Docker build, CSP). Don't extend it. The storefront is a separate app. |
| Deploy | One VPS, `deploy/docker-compose.prod.yml`, host nginx maps by `$host`, Cloudflare in front, GHCR images, deploy only changed apps | Add a `storefront` service and nginx routes. |
| Quality bar | Test IDs, contracts, service-coverage tests, coverage ratchets, e2e journeys J0–J11, error contract | New code follows the same rules (§15). |

**Gaps found that matter for this project**
- **Uploads are unsigned.** Uploads go from the browser straight to Cloudinary with an unsigned upload preset (`consumer/src/utils/upload.ts`). That preset lets anyone upload to the account. Move uploads to **signed** requests, with a signature issued by the backend after the permission check and scoped to a `stores/<consumer_id>/` folder. Do this in Phase 0. It also fixes the existing POS uploads.
- **There's no general audit log.** Only `inventory_audit_logs` exists. Add a small `store_audit_logs` table (who, what, which record, when, IP).
- **There are no public endpoints yet.** Everything needs a login today. A public API needs its own rate limits, caching and abuse controls (§9).
- **Promotions have no code field.** Customers can't type a code today. Promotions are only applied by staff or automatically.
- **Only one picture per variant.** `product_variants.image` holds a single picture, but the website needs a gallery.

---

## 3. Architecture

```
                 Cloudflare (DNS, TLS, WAF, Cloudflare for SaaS custom hostnames)
                                     │
                               host nginx (VPS)
        ┌──────────────┬─────────────┼───────────────────┬─────────────────────┐
  shop.posbuzz.xyz  api.posbuzz.xyz  admin.posbuzz.xyz   <shop>.<store-domain>  www.customshop.com
   POS app (consumer)  NestJS API    super-admin          └──────── storefront (Next.js) ────────┘
        │                  │                                          │
        │  /api/v1/consumer/online-store/*  (POS login + permission)  │  /api/v1/public/store/*  (no login,
        └────────────────►│◄──────────────────────────────────────────┘   host-scoped, rate-limited)
                           │
                     PostgreSQL (one DB, consumer_id on every row)
                           │
          Cloudinary · Cloudflare API · Meta Graph API · Google · couriers
```

### Components

**1. `backend/src/consumer/online-store/` (new NestJS module)**
- Admin endpoints for the POS app. Same JWT guard and `consumer_id` scoping as the other consumer modules.
- Each route checks a new permission key.
- Every write writes an audit entry.

**2. `backend/src/public-store/` (new NestJS module)**
- The public API for the storefront, under `/api/v1/public/store/*`.
- No login. The shop is chosen by the `Host` the storefront passes in a signed internal header (§4.4).
- Rate-limited per IP and per shop.
- Never returns cost, batch, vendor, exact stock above a cap, drafts or secrets.

**3. `storefront/` (new Next.js 16 app, App Router, `output: 'standalone'`)**
- A new top-level app in the monorepo, alongside `consumer/`, `admin/` and `portfolio/`.
- `proxy.ts` maps Host → shop (in Next.js 16, `middleware.ts` was renamed `proxy.ts`).
- Server Components call the public API.
- Caching is tagged per shop and per version (§10).
- It runs as one container on the VPS, on port 3003 for production and 4003 for staging.

**4. `consumer/` (POS app)**
- A new **Online Store** menu group with four sub-menus (§7).
- An "Online store" section on the product form.
- The existing Online Orders screen gains web-specific columns: source, campaign, payment method and transaction ID.

**5. `admin/` (super-admin)**
- Turns the Online Store on per plan or per shop.
- Sees every shop's domains and their status.
- Can suspend a storefront.

**Why one backend and not Flamingo's separate API**
- **Same database.** Orders, stock, customers and promotions already live in PosBuzz. A second API would need syncing, and the Flamingo doc's `x-pos-key` product sync and "New from POS" drafts exist only because they had two systems.
- **One login.** The login and permissions are already in this backend.
- **One quality gate.** It keeps one CI, one deploy and one set of invariants.

**What this changes from the Flamingo doc**
- "New from POS" becomes a filter: products not yet published.
- POS key rotation (`IntegrationKey`) is dropped.
- The separate `Product` / `Order` / `Customer` models are dropped.

---

## 4. Multi-tenancy and domains

### 4.1 Data scoping rules
- Every new table has `consumer_id`, apart from tables that hang off one that does. Every query filters by it. Every unique index starts with it.
- The storefront never sends a `consumer_id`. The backend resolves the shop from the host on every request.
- Cache tags, Cloudinary folders and audit entries all include `consumer_id`.
- Add integration-test invariants alongside INV-01…13:
  - **INV-14:** no published product without a category.
  - **INV-15:** every `store_domains.hostname` is unique and lowercase.
  - **INV-16:** no row in an online-store table points to another shop's product or category.

### 4.2 Website addresses (decision D1)

`*.posbuzz.xyz` already routes to the POS app: nginx's default upstream is the consumer app, and each shop logs in at `<subdomain>.posbuzz.xyz`. The website needs its own namespace. The options:

| Option | Example | Certificate cost | Notes |
|---|---|---|---|
| **A. New domain (recommended)** | `rupkotha.posbuzz.com` | Free (Universal SSL covers `*.posbuzz.com`) | Clean, short and brandable. Needs a domain purchase, so the owner must approve the spend. Also a separate zone for staging (`*.posbuzz-stg.shop` or similar). |
| B. Second level under ours | `rupkotha.shop.posbuzz.xyz` | Cloudflare Advanced Certificate Manager (about $10/month; unverified current price) | Universal SSL only covers one level of wildcard. |
| C. Suffix on the same level | `rupkotha-shop.posbuzz.xyz` | Free | No purchase, but it mixes POS and website names in one namespace. It also needs a reserved-name check against `consumers.subdomain`. |

**Decided (D1): A.** The owner provides a separate domain. Use one short domain for shop websites and use it for both free subdomains and the Cloudflare for SaaS CNAME target (`customers.posbuzz.com`). The website subdomain defaults to the shop's POS subdomain, and the owner can change it.

### 4.3 Custom domains

**Recommendation: Cloudflare for SaaS (Custom Hostnames).** This was researched against current Cloudflare docs.

- **Cost.** It works on a Free-plan zone, though it needs a payment method on file. The first **100 custom hostnames are free**, and each one after that is about **$0.10**. About 1,000 shops would cost roughly $90/month. **Approved by the owner (D5).**
- **Why not the alternatives.** Cloudflare issues and renews certificates for the shop's domain, and keeps the VPS IP hidden behind Cloudflare's protection. The alternative is self-managed certificates with Caddy on-demand TLS or certbot. That needs shops to point A records straight at our VPS, which exposes it and loses DDoS protection, and it adds a second certificate system to the single box.
- **Fallback.** Keep Caddy on-demand TLS documented as plan B.

**How the owner connects a domain.** This happens in POS → Online Store → Settings & Integrations → Domain.
1. The owner types `www.myshop.com`. The backend checks the format and that no other shop has it, then calls `POST /zones/{zone}/custom_hostnames` with `ssl: { method: "txt", type: "dv" }`.
2. The screen shows exactly which records to add at their registrar:
   - `CNAME www → customers.posbuzz.com`
   - the TXT records for pre-validation and the certificate, so the switch happens without downtime.
3. A background check polls `GET /custom_hostnames/{id}` until both `status` and `ssl.status` are `active`, then marks the domain **Live**. The state is shown in plain words: Waiting for DNS → Checking → Live → Needs attention.
4. After the domain is Live, it becomes the **primary host**. The `*.posbuzz.com` subdomain then redirects (302, temporary since D-104, because the main address can change) to it, with the path and query kept.
5. Removing the domain calls `DELETE` on the custom hostname, and the subdomain becomes primary again.

**Root domains (`myshop.com` without www).** Standard Cloudflare for SaaS needs a CNAME, and pointing an A record at a fixed IP is an Enterprise add-on. So v1 guidance is:
- Use `www.myshop.com` as the shop's address, and forward `myshop.com` to it at the registrar.
- Or move DNS to Cloudflare (free), which allows a CNAME at the root.
- The screen should explain this before the owner starts.

**SSL-mode risk (spike in Phase 0).**
- SYSTEM.md says the zones use **Full (strict)**.
- With Cloudflare for SaaS, the origin receives the customer's hostname as SNI. Our origin certificate (Cloudflare Origin CA for `*.posbuzz.com`) won't match it, so strict mode may return **526 errors** for custom domains.
- Test on staging first. Possible fixes:
  - a Configuration Rule that sets SSL mode to Full only for non-`posbuzz.com` hosts (availability on Free is unverified);
  - or a default nginx certificate that Cloudflare accepts under Full.
- Don't launch custom domains until this passes.

### 4.4 Request routing
- **nginx.**
  - Add `*.posbuzz.com` and a catch-all for custom hostnames that proxy to the storefront (3003), with `Host` preserved.
  - Unknown hosts get a 404 page from the storefront, never the POS app. The current `default` upstream is the POS app, so the custom-hostname catch-all must sit on its own `server` block.
  - Add `X-Accel-Buffering: no` for streaming.
- **Storefront `proxy.ts`.**
  - Reads `Host` from nginx's `$host` and ignores `X-Forwarded-Host`.
  - Strips the port and lowercases.
  - Rewrites to `/_s/[host]/…`.
  - Redirects non-primary hosts to the primary host.
- **Tenant lookup.**
  - `GET /api/v1/public/store/resolve?host=` returns the shop id, primary host, status and published version.
  - The storefront caches it with tag `host:<host>`.
  - Every storefront→API call sends `X-Store-Host` plus an HMAC (shared secret, internal network). The public API trusts that host only when the signature is valid.
  - The browser never calls the API directly with a shop id. Browser calls (cart quote, order) go through storefront route handlers, which add the signed host. This also keeps the API's CORS list small.

---

## 5. Data model (Prisma)

All new tables are tenant-scoped, named in snake_case like the existing schema, with Prisma models in PascalCase. Money is `Decimal(10,2)`, the same as `sales`.

**New tables**

| Model | Key fields | Notes |
|---|---|---|
| `Store` | `consumer_id` (unique), `status` (DRAFT \| LIVE \| SUSPENDED), `published_version_id`, `fulfilment_branch_id`, `stock_source` (BRANCH \| ALL_BRANCHES), `currency` BDT, `created_at` | One per shop. Created when the shop turns the Online Store on. |
| `StoreDomain` | `consumer_id`, `hostname` (unique, lowercase), `kind` (SUBDOMAIN \| CUSTOM), `is_primary`, `cf_hostname_id`, `status`, `ssl_status`, `verification` Json, `last_checked_at` | At most one primary per store. |
| `StorefrontVersion` | `consumer_id`, `status` (DRAFT \| PUBLISHED \| ARCHIVED), `data` Json (validated by a schema), `created_by`, `published_at` | Holds the home page, header, menu, look, about, footer, chat, sections and SEO site settings. Keep the last 20 published versions. |
| `StoreMedia` | `consumer_id`, `kind`, `cloudinary_public_id`, `width`, `height`, `bytes`, `mime`, `alt`, `focal_x`, `focal_y`, `created_by` | One row per uploaded picture. |
| `ProductWeb` | `product_id` (unique), `consumer_id`, `is_published`, `published_at`, `slug` (unique per shop), `seo_title`, `seo_description`, `web_description`, `size_chart_enabled`, `size_chart` Json `{cols, rows}`, `ask_for_size`, `goes_well_with` Int[] | Web-only fields. Products stay in `products`. |
| `ProductWebImage` | `product_id`, `media_id`, `position`, `alt`, `variant_id?` | Gallery. Position 0 is the main picture. |
| `CategoryWeb` / `TagWeb` | `category_id` or `tag_id`, `slug`, `is_visible`, `position`, `cover_media_id` | Web fields for existing categories and tags. |
| `SlugRedirect` | `consumer_id`, `entity`, `from_slug`, `to_slug` | Keeps old links working (permanent redirect, 308). |
| `StoreDeliverySetting` | `consumer_id`, `inside_dhaka`, `outside_dhaka`, `free_over`, `free_over_scope`, `few_left_threshold` | Could later become delivery zones per district. |
| `StorePaymentMethod` | `consumer_id`, `method` (COD \| BKASH_MANUAL \| NAGAD_MANUAL), `enabled`, `instructions`, `account_masked`, `position` | Offline methods only. Online gateways use `StorePaymentGateway`, `PaymentAttempt` and `GatewayToken` (§13.5). |
| `PlanFeature` / `ConsumerFeatureOverride` | §8.2 | The Online Store on/off switch and its limits per plan, plus super-admin overrides. |
| `OnlineOrderMeta` | `sale_id` (unique), `consumer_id`, `source` (WEB), `utm_*`, `fbclid`, `fbc`, `fbp`, `consent`, `landing_path`, `event_id`, `payment_method`, `payment_ref`, `idempotency_key` | Created in the same transaction as the sale. This replaces Flamingo's `OrderAttribution`. |
| `StoreIntegration` | `consumer_id`, `kind` (META \| GA4 \| GSC \| WHATSAPP), `config` Json, `secret_enc`, `status`, `last_checked_at` | Pixel ID, Conversions API token, GA4 ID, Search Console token. |
| `CampaignSnapshot` | `consumer_id`, `date`, `level`, `external_id`, `name`, `spend`, `impressions`, `clicks`, `purchases_reported`, `value_reported` | Append-only. Filled by a daily job (Phase 4). |
| `StoreAuditLog` | `consumer_id`, `user_id`, `action`, `entity`, `entity_id`, `diff` Json, `ip`, `created_at` | Read-only in the POS. |

**Changes to existing tables**
- **`promotions`.** Add these fields:
  - `code` (nullable; unique per shop when set; stored uppercase);
  - `channel` (POS \| WEB \| BOTH, default POS);
  - `show_on_site`;
  - `site_label`.
  Promotions that already exist keep working unchanged.
- **`sales`.** No new columns. Web orders are `is_online_order = true`, and `OnlineOrderMeta` holds the web data.
  - Decide how web orders are numbered (`sale_number` prefix `W-`?).
- **`permissions`.** Add new rows (§8). Existing roles get none of them by default, except the shop owner's admin role.
- **Migrations are additive only.** There are no destructive changes, so they pass the destructive-migration guard. Each one has a matching empty `migrate diff`.

---

## 6. Checkout and order flow

### Cart and quote
1. The browser sends `[{variant_id, qty}]`, the delivery area and an optional promo code to the storefront route handler, which calls `POST /public/store/quote`.
2. The server works out:
   - prices (regular price; wholesale is never shown on the web);
   - the promotion, using the same engine and rules as the POS;
   - delivery, including the free-over rule;
   - sellable stock in the fulfilment branch or branches, using the D-077 rule (quantity − reserved, not expired).
3. It returns line totals, discount, delivery, total and any plain messages, for example "Spend ৳350 more to use this code" or "Only 2 left".

### Placing an order
`POST /public/store/orders` carries the cart, customer name, phone, address, area, payment method, consent and tracking data, plus an **idempotency key**. Everything happens in one database transaction:
1. Re-quote on the server. Any price sent by the browser is ignored.
2. Find or create the `customer` by (`consumer_id`, `phone`).
3. Create the `sale` with:
   - `is_online_order = true` and `online_order_status = PENDING`;
   - `branch_id` = the fulfilment branch;
   - `shipping_cost` = delivery;
   - `payment_status = due` for cash on delivery;
   - `cod_amount` = total.
4. **Reserve stock:** increment `reserved_quantity` on batches, oldest first. Don't deduct yet.
5. Count promotion usage.
6. Create `OnlineOrderMeta`.
7. Write the audit entry.

**Steps 3–4 need a team decision (D3).** The existing sales service deducts stock when it creates a sale, and reserves only for delivery-later. There are two options:
- **(a)** Web orders use the delivery-later reservation path until staff mark them CONFIRMED.
- **(b)** Web orders deduct immediately, and cancelling restocks.

**Decided (D3): (a) hold (reserve) stock, then deduct on CONFIRMED.** Unconfirmed web orders (fake orders are common with cash on delivery) shouldn't take stock out of the POS. An expiry job releases reservations on orders left PENDING longer than X hours.

### After the order is placed
- The POS shows an alert and the order appears in Online Orders.
- Staff Confirm, assign a delivery partner, then move it through to Delivered. All of this is existing behaviour, including the partner ledger and the COD payment.
- The customer tracks the order at `/track?order=W-1042&phone=…`. The order number plus phone is required, and the endpoint is rate-limited.

**Fake-order controls.** These matter in Bangladesh:
- rate limits per IP and per phone;
- Cloudflare Turnstile (free) on checkout;
- an optional one-time SMS code on the phone number (later phase);
- the owner can block a phone number.

---

## 7. POS menu (information architecture)

A new top-level group, **Online Store**, sits in `consumer/src/menuItems.tsx`. It only shows when the shop's plan includes it and the user has at least one online-store permission. Each sub-menu is one page with tabs, and the selected tab is in the URL (`/online-store/storefront?tab=home`).

| Sub-menu | Tabs | Notes vs. Flamingo doc |
|---|---|---|
| **Storefront** | Home page · Header & menu · Products (publish, pictures, size chart, "Goes well with") · Collections & tags · Look · About & footer · Chat · Page sections · Picture sizes (help) | "New from POS" becomes a filter in Products: **Not on website yet**, with a count badge. Bulk publish, hide, set category and add tag. |
| **SEO & Google** | Search appearance · Keywords · Product pages · Connect Google tools · SEO health | As in the doc. |
| **Marketing & Ads** | Overview · Campaigns · Sales attribution · Profit by product · Offers & promo codes | Offers reuse Promotions. The profit maths reuses batch cost from `sale_item_batches`. |
| **Settings & Integrations** | Store status (on/off, maintenance) · Domain · Delivery · Payments · Couriers · Integrations (Meta, Google, WhatsApp) · Alerts | Couriers = the existing **Delivery partners**, plus a tracking-link template. There's no second courier list. |

**Elsewhere in the POS**
- **Product add/edit page:** an "Online store" card with Publish, slug, web description, pictures and size chart, so staff don't have to switch screens.
- **Online Orders:** new columns Source (POS / Web), Payment method / trx ID and Campaign, and a "Web orders" filter.
- **Dashboard:** a small "Online store" widget showing new web orders and visits (Phase 4).

**Edits are drafts until published.** The Storefront, SEO and Look tabs share the bar **Save draft · Preview · Publish**:
- Preview opens the real storefront with a short-lived signed preview token.
- Publish writes a new `StorefrontVersion` and revalidates the cache.
- Product publish and hide take effect immediately, because they are per-product actions.

---

## 8. Online Store as a plan feature, with its own permissions

The Online Store is a **separate, paid feature**. Not every plan includes it. Inside a shop, it has **its own permission group**, so the owner decides which staff can do what in the web shop, independently of their POS permissions.

### 8.1 How PosBuzz permissions work today (from the code)
- `permissions` is a flat list of `action` strings (`sales`, `add_product`, …).
- `plan_permissions` says which actions a plan includes. `users.service.assertWithinPlan` stops a role from granting anything outside the plan.
- When a shop is created, its **Admin** role gets every permission in the plan, and a "Cash In Charge" role is seeded.
- The JWT strategy loads the role's actions into `request.user.permissions`. The POS app hides menu items with `RequirePermission`.
- **Gap (existing bug, fix in P0).** Changing a shop's plan (`admin/consumer/services/consumer.service.ts`) resets **only the Admin role**. Other roles keep permissions the new plan does not include, so after a downgrade, staff could keep Online Store access. `plan.service.update` already strips removed permissions from every role. The per-shop plan change must do the same.

### 8.2 Two layers: the shop has the feature, and the person has the permission

**Layer 1: feature (per shop).** This decides whether this shop has the Online Store at all, and its limits.
- New table `plan_features`: `plan_id`, `feature_key`, `limit_value?`. Example rows:
  - `online_store`
  - `online_store.custom_domains` (limit 1)
  - `online_store.products` (limit 500, null = unlimited)
  - `online_store.payment_gateways` (limit; null = all)
  - `online_store.marketing` (Meta/GA reports)
- New table `consumer_feature_overrides`: `consumer_id`, `feature_key`, `enabled`, `limit_value?`, `expires_at?`, `reason`, `granted_by` (super-admin). Used for trials, paid add-ons on a lower plan, and support exceptions.
- **Effective feature** = the plan feature, unless an override exists that hasn't expired. A single `FeatureService.has(consumerId, key)` / `limit(consumerId, key)` answers it, cached for 60 seconds and invalidated on plan or override change.

**Layer 2: permission (per role).** This decides who in the shop can do what.
- Online Store permission rows are shown only when the shop has the feature.
- Every Online Store endpoint has two checks: `@RequireFeature('online_store')` and `@RequirePermission('online_store.…')`. They run on every request, so turning the feature off takes effect immediately, even for a JWT already issued.

### 8.3 Permission group "Online Store"
- Add `module` (`POS`, `ONLINE_STORE`, `ERP`, …), `label` and `description` columns to `permissions`. The role editor and the plan editor then show grouped, readable checkboxes instead of raw action names.
- The existing actions are back-filled as `POS`.

| Key | Allows | Seeded on role |
|---|---|---|
| `online_store.view` | See the Online Store menu and dashboards (read-only) | Admin, Store Manager |
| `online_store.storefront.edit` | Home page, header, menu, look, about, chat, sections (draft) | Admin, Store Manager, Store Editor |
| `online_store.products.edit` | Web fields of products: pictures, description, size chart, SEO, collections and tags | Admin, Store Manager, Store Editor |
| `online_store.publish` | Publish the site and products, restore versions | Admin, Store Manager |
| `online_store.seo` | **Edit** SEO & Google; the screen is readable with `online_store.view` (D-110) | Admin, Store Manager |
| `online_store.marketing` | Marketing & Ads reports | Admin, Store Manager |
| `online_store.offers` | Create, change or delete a promotion that applies on the website, in addition to `promotions.manage` (D-110) | Admin, Store Manager |
| `online_store.orders` | **Manage** web orders (D-110): change the status of a web order, verify a manual bKash transaction, ask the gateway again, block a phone. Includes seeing them. The existing `sales` permission still applies on the Online Orders screen. | Admin, Store Manager, Order Handler |
| `online_store.orders.view` | **See** web orders and the blocked numbers (D-110). | Admin, Store Manager, Order Handler |
| `online_store.settings` | Delivery, couriers, alerts, store on/off, domain | Admin |
| `online_store.payments` | **Manage** the payment settings: turn gateways and send-money methods on and off, run the connection test (D-110) | Admin |
| `online_store.payments.view` | Open the Payments screen and an order's payment window, read-only (D-110) | Admin, Store Manager, Order Handler |
| `online_store.payments.refund` | Refund an online payment or send a refund again (D-110) | Admin |
| `online_store.messages.sms`, `online_store.messages.email` | Switch the order-placed and payment-received SMS, or email (D-111) | Admin |
| `online_store.secrets` | Enter or replace gateway keys and Meta/Google tokens | Admin only (and never another role unless the owner grants it) |

**Default roles** are created when the feature turns on for a shop. Only the keys the plan includes are seeded:
- **Store Manager:** everything except `secrets` and `settings`.
- **Store Editor:** content and products, no publish.
- **Order Handler:** web orders only.

The owner can edit or delete these roles like any other role.

### 8.4 What happens when the feature turns off (downgrade, expiry, suspension)
- The storefront switches to **SUSPENDED**. It shows a polite "temporarily closed" page with HTTP 503, `Retry-After` and `noindex`.
- Checkout is refused by the server.
- The Online Store menu shows a read-only notice: "Your plan no longer includes the Online Store" with an Upgrade button.
- Data, domains and gateway credentials are **kept for 90 days**, then the super-admin is prompted to clean up. Custom hostnames stay in Cloudflare for 30 days, then are deleted to avoid cost.
- Online Store permissions are removed from all of the shop's roles, using the fixed plan-change logic from 8.1. They are restored on re-upgrade, from the default role templates.

### 8.5 Super-admin (admin/)
- **Plan editor:** an "Online Store" feature section with limits (products, custom domains, gateways, marketing).
- **Shop page:** feature overrides (trial until a date, add-on), store status, domains and their Cloudflare status, enabled gateways (status only, never the secrets), and a **Suspend store** switch.
- **Support-assisted setup** (see 13.4) uses a time-limited support session that is fully audited.

## 9. Security

Based on the Flamingo doc §13, adapted to PosBuzz.

1. **One login.** The existing JWT cookie (HttpOnly). There is no storefront admin login. Writes keep the existing Origin/CORS checks.
2. **Public API hardening.**
   - Signed `X-Store-Host` from the storefront.
   - Per-IP and per-shop rate limits on quote, order, tracking and resolve.
   - Turnstile on checkout.
   - Responses are cacheable and never contain cost, batch, vendor, drafts or exact stock (show "In stock", "Few left" or "Sold out").
3. **Money.** Prices, discounts, delivery and stock are calculated only on the server. A browser-sent price is rejected.
4. **Uploads.**
   - Signed Cloudinary uploads, issued by the backend after the permission check, into folder `stores/<consumer_id>/`.
   - JPEG, PNG or WEBP only, 3 MB maximum, with Cloudinary's `allowed_formats` and size limits set on the upload preset.
   - Strip EXIF on delivery (`fl_strip_profile` / default behaviour).
   - Fix the existing unsigned preset at the same time.
5. **Secrets.**
   - AES-256-GCM encryption at rest, with the key from the server env (`/opt/posbuzz*/env/`).
   - Write-only, masked as `••••1234`, never logged.
   - Covered by the existing `check-masked-errors` style rules.
6. **Text input.**
   - Every field has a length, type and pattern check (DTOs with class-validator).
   - Storefront version JSON is validated against a schema before saving.
   - Rich text is rendered as escaped plain text. If rich text is needed later, sanitise it on the server.
   - Links must be `/…` or `https://…`.
7. **Audit.** `StoreAuditLog` records every save, publish, restore, domain change, integration change, permission change and secret change. Actions by PosBuzz support in a support session are marked as such and shown to the owner (§13.4).
8. **CSP on the storefront.** Meta and Google scripts are allowed only after consent, and only from their documented hosts. Configure this per host in nginx or as a Next.js header.
9. **Tenant isolation tests.** For every public and admin endpoint, a test proves that shop A can't read or change shop B's data.

---

## 10. Storefront app

### Pages
Home, shop listing (category, tag, search, sort), product page, cart drawer, checkout, order placed, track order, about/contact, 404, "temporarily closed". Plus `sitemap.xml`, `robots.txt`, a web app manifest and the browser icon per shop.

### Theme
One theme, built mobile-first, which is how most Bangladeshi shoppers will visit. It is driven by the published version data:
- colours as a CSS variable;
- headline font: Elegant or Modern;
- section order and on/off.

The Flamingo demo's look ("Find Our Nest", "My Fitting Room", size guide) is just this theme with Flamingo's text. More presets later.

### Images
- Cloudinary URL transformations with `srcset`/`sizes` and explicit `width`/`height`.
- Lazy-load below the fold. The first hero image gets `fetchpriority="high"`.
- The focal point is applied as Cloudinary's `g_xy_center` / `x`, `y`, or as CSS `object-position`.

### Caching and publishing
- Data fetches are tagged `store:<consumer_id>`, `product:<id>` and `host:<host>`.
- **On publish,** the backend calls the storefront's internal `POST /api/revalidate` (shared secret, internal network). That calls `revalidateTag('store:<id>', { expire: 0 })`, so the next visitor gets fresh content. Next.js 16 needs the two-argument form.
- **On product publish/hide or a price change,** revalidate `product:<id>` and the shop's listing tags.
- **On a stock change,** don't purge everything. Product pages show stock from a short-lived uncached request: a client-side fetch, or a 30–60 s cache window.
- **One storefront container** with a persistent volume for `.next/cache`. This avoids Next.js's per-instance cache problem. If we ever run 2 or more containers, add a Redis cache handler (Redis is already optional in PosBuzz).
- Cloudflare doesn't cache the HTML. Next.js sends `private, no-cache` for dynamic pages. Static assets under `/_next/static` are cached at the edge.

### Performance budget
Largest Contentful Paint (LCP) under 2.5 s on a mid-range Android over 4G, measured with Lighthouse in CI on two sample shops.

---

## 11. SEO (per shop)

Everything comes from the published version and `ProductWeb`, using the primary host:
- `<title>`, meta description, `og:*`, `twitter:*` and canonical (`metadataBase` = the primary host).
- `noindex` when the store is not live, when "Let Google find my website" is off, and on all staging hosts. On staging, `X-Robots-Tag: noindex` is also set in nginx.
- A per-host `sitemap.xml` (home, shop, visible categories and tags, published products), rebuilt on publish. A per-host `robots.txt` that blocks `/checkout`, `/track` and `/api/`, and points to the sitemap.
- Structured data:
  - `Product` (name, pictures, description, price in BDT, availability);
  - `LocalBusiness` (address, hours, phone, `sameAs` the Business Profile link);
  - `BreadcrumbList`.
- Permanent redirects (308) for changed slugs (`SlugRedirect`) and temporary ones (302) from non-primary hosts (D-104).
- Search Console verification meta tag. The SEO health score (9 checks) is the same as in the Flamingo doc.

---

## 12. Marketing and Ads (Phase 4). Superseded by §27.6: no ad-spend import, no Meta app

**Per-shop connections**
- Meta Pixel ID, Conversions API token (encrypted), optional test event code, GA4 measurement ID.
- Only that shop's tags load on that shop's site. A platform-level tag is optional and shouldn't share cookies.

**Consent**
- Cookie banner. Pixel and GA4 load only after Accept.
- The order stores `consent`.

**Events**
- Browser events: `PageView`, `ViewContent`, `AddToCart`, `InitiateCheckout`, `Purchase`.
- The server sends `Purchase` through the Conversions API when the order is created.
- Both use the same `event_id = purchase_<sale_id>`, so Meta counts it once (dedup window 48 h).
- Hash the phone in Meta's format (`8801…`, SHA-256). Send `fbp`, `fbc`, IP and user agent.

**Tracking capture**
- UTM tags and `fbclid` are kept in a first-party cookie for 30 days and copied to `OnlineOrderMeta`.

**Ad spend**
- Connect a Meta ad account with read-only scope (`ads_read`).
- A daily job stores `CampaignSnapshot` rows.
- Ad-spend data has to come from the Meta Marketing API through an app that Meta has reviewed. Plan time for **Meta app review and Business Verification** (D6). This is often the slowest part.

**Reports**
- Money spent, Meta's purchases vs. orders our store confirms, cost per order, the two return-on-ad-spend figures (clearly labelled), estimated profit after ads (contribution, not net profit), and per-campaign advice labels.
- Advice only. The system never changes anything inside Meta.
- Profit uses actual batch cost from `sale_item_batches`, so it matches the business report's cost logic.

---

## 13. Payments

**Decided (D7):** each shop uses **its own merchant account** with each gateway. The shop owner (or PosBuzz staff on their behalf) enters the shop's API keys, tests them, and turns the gateway on. Money settles directly to the shop, so PosBuzz never holds funds and needs no payment licence.

The gateway facts below come from each provider's public developer docs, checked 29 Nov 2026. Items marked *unverified* rest on community SDKs because the official docs need a merchant login. They must be confirmed with a pilot merchant before that gateway is built.

### 13.1 Payment methods at checkout

| Method | How it works | Phase |
|---|---|---|
| Cash on delivery | The existing COD and delivery-partner flow | P1 |
| bKash / Nagad manual ("Send Money") | The customer sends money to the shop's number and enters the transaction ID. Staff verify it, then Confirm. Recorded, not charged. | P3 |
| Online gateways | SSLCommerz, bKash Tokenized Checkout, Nagad, EPS, aamarPay, ShurjoPay, PayStation, PortWallet, Walletmix, each on the shop's own account | P3 (first batch), P5 (rest) |

The shop chooses which methods to show, in what order, and an optional fee or discount per method later. The plan limit `online_store.payment_gateways` can cap how many gateways a plan allows.

### 13.2 One adapter per gateway, one payment pipeline

New module `backend/src/consumer/online-store/payments/`. Each gateway is an adapter implementing the same interface:

```ts
interface PaymentGatewayAdapter {
  id: 'sslcommerz'|'bkash'|'nagad'|'eps'|'aamarpay'|'shurjopay'|'paystation'|'portwallet'|'walletmix';
  requiredFields: FieldSpec[];      // drives the settings form: text | secret | pem, label, help text
  webhookSetup: 'none'|'per-request'|'panel'|'ask-support';   // tells the UI what to show
  testCredentials(ctx): Promise<{ ok: boolean; message?: string }>;
  initiatePayment(ctx, input): Promise<{ redirectUrl: string; gatewayRef: string }>;
  handleCallback(ctx, req): Promise<{ attemptId?: string; gatewayRef: string; hint: PayStatus }>; // never trusted
  verify(ctx, gatewayRef, expected): Promise<{ status: PayStatus; amount?: string; gatewayTxnId?: string; matchesOrder: boolean }>;
  refund?(ctx, p): Promise<{ ok: boolean; refundId?: string; pending?: boolean }>;  // optional: button hidden if absent
}
```

**The single payment pipeline**
1. **Place the order.** Checkout creates the order (stock held, §6). The order is `payment_status = pending`.
2. **Create a payment attempt.** We create a `PaymentAttempt` with our own unique id, used as the gateway's `tran_id`, `invoice_number` or `order_id`.
3. **Send the customer to the gateway.** `initiatePayment` returns the gateway's page, and the customer is redirected there.
4. **Treat the return and IPN as hints.** The customer comes back to the storefront's `/pay/return/<gateway>?a=<attemptId>`. The gateway may also call our IPN/webhook. Both are hints only: **none of these gateways signs the browser return in a way we should trust.**
5. **Verify on the server.** `verify()` calls the gateway's own status or validation API. Only then:
   - mark the attempt **paid**, checking the amount and our attempt id;
   - add a `sale_payments` row;
   - set the order to paid;
   - write the audit entry.
6. **Make it idempotent.** One attempt is processed once, using a row lock on the attempt. That covers the callback and the IPN arriving together, and refreshes.
7. **Reconcile.** A job re-verifies attempts still open at about 2, 5, 10 and 30 minutes, then 1, 3, 6, 12 and 24 hours after the attempt started, and runs every minute so each point is kept (D-102). A return, IPN or staff check never delays a scheduled one. This covers gateways with no IPN and customers who close the browser. After the 24 hour check an attempt that is still unpaid expires and is not asked again; if the customer's return had claimed success, staff are told "Payment unconfirmed, check the gateway panel" and can check again. A return that claims success is never closed by an unpaid answer, and paying again waits 10 minutes. The order stays PENDING for staff, or is cancelled by the hold-expiry rule (D3).

**Recording money in PosBuzz**
- Add a system-only `PaymentMethodEnum` value **`ONLINE_GATEWAY`**, like the existing `DELIVERY_PARTNER`. The gateway id and transaction id go in `sale_payments.reference` and in `PaymentAttempt`.
- The business report must count it as **digital money collected**. That needs a small change to the report and its formula doc, plus tests. The report is heavily tested, so treat this as its own task.

**Refunds**
- When staff process a **return** on a gateway-paid web order in the existing Returns flow, the screen offers **"Refund to bKash / SSLCommerz …"** where the adapter supports `refund`. Otherwise it offers the existing refund methods, with a note to refund manually in the gateway panel.
- Refunds are recorded as `return_payments`.
- Asynchronous refunds (PortWallet) show "Refund pending" until the reconcile job confirms.

### 13.3 Gateway facts (what the shop enters, what we must handle)

| Gateway | Shop enters | Flow | Webhook / IPN | Server-side check | Refund API | Notes |
|---|---|---|---|---|---|---|
| **SSLCommerz** | `store_id`, `store_passwd` | Redirect to the hosted page | **Sent per request** (`ipn_url`), so nothing to paste | Validation API by `val_id` | Yes | Official Node SDK `sslcommerz-lts`. Unique `tran_id` of 30 characters max. Amount 10–500,000 BDT. |
| **bKash** (Tokenized Checkout v2) | `username`, `password`, `app_key`, `app_secret` | Grant token → create → redirect → **execute** (mandatory) | Optional, set up by **bKash support** (AWS SNS). We don't depend on it. | Execute + Query Payment | Yes (up to 10 partial, 60 days) | **Token grant/refresh is limited to 2 calls per hour per app.** Going over blocks the app for 1 hour. Cache tokens per shop in the DB with a lock (Redis is off by default). Server IP whitelist for production is *unverified*: ask at onboarding. No official SDK; write our own (5 calls). |
| **Nagad** | Merchant ID, merchant number, **merchant private key (PEM)**, **Nagad public key (PEM)** | Initialise (RSA-encrypted and signed) → complete → redirect | Callback per request. No known panel webhook. | Verify API by `payment_ref_id` | *Unverified* | Docs are given only at onboarding. Key pairs are exchanged with Nagad per shop. Customer IP header required. Server IP whitelist reported (*unverified*). Heaviest setup, so offer staff help. |
| **EPS** | Merchant ID, store ID, hash key, username, password | Get token → initialise → redirect | Callbacks per request. IPN *unverified*. | Transaction status API | *Unverified* | Every call is signed with HMAC-SHA512 (`x-hash`). **Requests must come from the merchant's registered domain**, so each shop must register **our API domain** on its EPS account. Docs are behind the merchant login. |
| **aamarPay** | `store_id`, `signature_key` | Redirect. Success/fail come back as a **POST**. | IPN URL is **given to aamarPay support**. Optional. | Search Transaction API (check `status_code` and amount) | *Unverified* | Callback body is unsigned, so always verify. Public sandbox credentials. |
| **ShurjoPay** | `username`, `password`, `prefix` | Token → secret-pay → redirect | **None documented**, so rely on the reconcile job | Verification API (`sp_code` 1000 = success) | *Unverified* | Token lifetime unclear (15 min vs 1 h), so cache it. Official SDK `shurjopay` is built for one account at a time; call the API directly. |
| **PayStation** | `merchantId`, `password` | `POST /initiate-payment` (form) → redirect to `payment_url` → the browser returns to `callback_url` with `status`, `invoice_number`, `trx_id` | IPN: one merchant-wide address given to PayStation support (`ask-support`), JSON, successful payments only, unsigned | `POST /transaction-status` (header `merchantId`, form `invoice_number`): `data.trx_status`, `data.payment_amount` | None documented (refund in the PayStation panel) | **Built (D-103)** from the official documentation page (read with a headless browser; plain fetches get 403) and the official WooCommerce plugin, against a mock only. Hosts `sandbox.paystation.com.bd`, `api.paystation.com.bd`. Checked by hand against the real sandbox (D-103); failed-payment words, the IPN and live behaviour are unverified. |
| **PortWallet / PortPos** | `app_key`, `secret_key` | Create invoice → redirect | **Sent per request** (`ipn_url`) | IPN validate / retrieve invoice | Yes (asynchronous, up to 5 partial) | Auth header is time-based (`md5(secret + unix time)`), so server clock sync matters. Many required billing/shipping fields: fill from checkout. |
| **Walletmix** | *Unknown* | *Unknown* | *Unknown* | *Unknown* | *Unknown* | **No public docs found; walletmix.com now looks like a different business.** Defer until a merchant gives us the current docs and test credentials, or drop it. |

### 13.4 Setting up a gateway in the POS (and staff help)

Location: POS → Online Store → Settings & Integrations → **Payments**. Each gateway is a card.

1. **Status and controls.** Each card shows the status (Not set up · Testing · On · Needs attention), a Sandbox/Live switch, and an On/Off switch. The display name and instructions shown at checkout are editable.
2. **Credentials form.**
   - The form is generated from the adapter's `requiredFields`.
   - Secrets are write-only. After saving, they show as `••••1234`.
   - PEM fields accept multi-line input and check the format.
   - Saving needs the `online_store.secrets` permission.
3. **Test connection button.** It runs `testCredentials` against the gateway's real API (sandbox or live) and gives a plain result: "Connected", or "Wrong store ID or password", etc. A gateway can be turned **On** only after a successful test in Live mode.
4. **"What to give your gateway" box.** This is shown only when needed, with copy buttons. What's in it depends on the gateway:
   - **Webhook / IPN URL:**
     - for `panel`: paste it into the gateway panel;
     - for `ask-support`: send it to the gateway's support team. aamarPay is one; bKash is optional.
   - **Domain to register** (EPS): our API domain.
   - **Server IP to whitelist**, if the gateway asks (bKash/Nagad, *unverified*): our VPS outbound IP. If it ever changes, every shop's gateway is affected, so keep it stable and document it.
   - **Callback/return URLs**, for gateways that need them registered (none known so far, because all send them per request).
5. **Staff-assisted setup** (D11).
   - The shop owner opens a support ticket (the existing `support_tickets` feature) and ticks "Allow PosBuzz support to set up my payment gateway".
   - Super-admin then gets a **time-limited support session** (for example 24 hours) that can enter credentials, test, and turn on, for that shop only.
   - Every action is written to `StoreAuditLog` as "by PosBuzz support (name)", and the owner sees it in the activity log.
   - Support can **never read back** saved secrets.
   - Nagad key-pair generation can be done in this session: we generate the pair, show the public key to send to Nagad, and store the private key encrypted.

**Webhook URL scheme** (on the API domain, not the shop's domain, so it doesn't change when the shop adds a custom domain):
`https://api.<api-domain>/api/v1/public/pay/<gateway>/<webhookToken>/ipn`
- `webhookToken` is a random id per shop and gateway, stored on `StorePaymentGateway`.
- It identifies the shop without exposing `consumer_id`, and can be rotated, which immediately invalidates the old URL.
- The browser return goes to the shop's own storefront host, which calls the backend to verify.

### 13.5 Data model additions
- **`StorePaymentGateway`:** `consumer_id`, `gateway`, `mode` (SANDBOX \| LIVE), `enabled`, `display_name`, `instructions`, `credentials_enc` (AES-256-GCM, separate key per environment), `credentials_hint` Json (last 4 characters per field), `webhook_token`, `last_test_at`, `last_test_ok`, `status`, `position`. Unique on (`consumer_id`, `gateway`).
- **`PaymentAttempt`:** `id` (our reference, sent to the gateway), `consumer_id`, `sale_id`, `gateway`, `mode`, `amount`, `status` (CREATED \| REDIRECTED \| PAID \| FAILED \| CANCELLED \| EXPIRED \| REFUNDED \| PARTIAL_REFUNDED), `gateway_ref`, `gateway_txn_id`, `raw_last` Json (secrets stripped), `verified_at`, `created_at`.
- **`GatewayToken`:** `consumer_id`, `gateway`, `mode`, `token_enc`, `refresh_enc`, `expires_at`, `refreshed_at`. Used for bKash, ShurjoPay and EPS. Refresh happens under a database advisory lock, so two requests never refresh at once (bKash allows only 2 per hour).
- **`PaymentWebhookLog`:** gateway, shop, received time, verified yes/no, attempt id, IP, trimmed body. It is for support debugging and keeps 30 days.

### 13.6 Build order (D10)

| Batch | Gateways | Why |
|---|---|---|
| **P3a** | Pipeline, settings UI, manual bKash/Nagad, **SSLCommerz**, **bKash** | SSLCommerz covers cards, wallets and banking in one account. bKash is the most used wallet. Both have public docs. |
| **P3b** | **aamarPay**, **ShurjoPay**, **PortWallet** | Public docs and sandboxes. Similar redirect + verify flows. |
| **P5** | **Nagad**, **EPS**, **PayStation** | Docs need a merchant login, plus key exchange (Nagad) or domain registration (EPS). Build each one when a pilot shop with an account is ready to test. |
| **P5 / maybe** | **Walletmix** | Only if current docs exist. |

**Every gateway is done only when all of these pass against its sandbox:**
- a test payment, a failed payment and a cancelled payment;
- the IPN-before-return race;
- a closed browser, recovered by the reconcile job;
- an amount mismatch, which is rejected;
- a refund (if supported).

Plus one live ৳10 payment with a real merchant before it is offered to all shops.

## 14. Deployment and operations

**Compose and nginx**
- Add a `storefront` service to `docker-compose.prod.yml` and staging: production port 127.0.0.1:3003, staging 4003.
- New nginx `server` blocks:
  - `*.posbuzz.com` (the website domain) on an Origin CA wildcard certificate;
  - a catch-all for custom hostnames, proxying to 3003 with `Host` preserved;
  - staging equivalents.
- Firewall: allow 443 only from Cloudflare IP ranges (if not already), and use `CF-Connecting-IP` for the real IP.

**Cloudflare**
- The new zone, wildcard DNS and Origin CA certificate.
- Cloudflare for SaaS enabled on the website zone, with the fallback origin and the `customers.` CNAME target.
- A scoped API token (Custom Hostnames edit on that zone only), stored in the server env.

**CI and deploy**
- Add `storefront` to `ci.yml` (lint, typecheck, unit tests, build, Docker build, audit) (**done, D-092**) and to the changed-app deploy logic and smoke tests (**not done**).
- **What Step 11 needs for the storefront (D-092):**
  - `deploy.yml`: a `storefront` matrix entry (`context` and `paths` = `storefront`, `file` = `storefront/Dockerfile`; no build-time values, so one image serves both environments), the compose service and image tag, rollback, a smoke test.
  - Container env: `STORE_API_URL` (internal backend address, no `/api/v1`), `STORE_INTERNAL_SECRET` (same value as the backend, in `/opt/posbuzz*/env/`), `STOREFRONT_CLIENT_IP_HEADER=x-real-ip`, `STOREFRONT_NOINDEX=true` on staging, `STOREFRONT_ORDERS_ENABLED` only after 5c-2. Health check `GET /api/health`; it listens on 3000 inside the container.
  - nginx: pass `Host` unchanged and set `X-Real-IP` from the real visitor address. Behind Cloudflare, `$remote_addr` is Cloudflare's unless `real_ip_header CF-Connecting-IP` is configured, which would put many visitors in one rate limit.
  - Backend env: `STORE_BASE_DOMAIN`, `STORE_INTERNAL_SECRET`, `CLOUDINARY_CLOUD_NAME`. TLS in front: canonical and redirect addresses are always https without a port outside `*.localhost`.
  - More than one storefront container is fine for correctness (each has its own short cache).
- Add Playwright journey **J12 "web order"**: publish a product → place a cash-on-delivery order on a test subdomain → see it in Online Orders → confirm → deliver.

**Background jobs**
- The custom-hostname status poller, the reservation-expiry job and the Meta daily snapshot.
- Use the existing scheduler approach in the backend (Nest `@Cron`), because RabbitMQ and Redis are off by default.

**Monitoring**
- Add storefront health to Healthchecks/UptimeRobot.
- Alert on a spike in 5xx responses or in failed order placements.

---

## 15. Testing (fits the existing rules)

- **Test IDs.** New prefixes: `[BE-STORE-…]`, `[BE-PUB-…]`, `[CO-STORE-…]`, `[SF-…]` for the storefront, `[E2E-J12]`.
- **Service coverage.** Every new service method gets tagged tests, as `backend/test/service-coverage/` requires.
- **Contracts.** Public API response fixtures go in `contracts/`, and the storefront tests against them.
- **Invariants.** INV-14…16 (§4.1).
- **Acceptance.** The Flamingo doc §10 checklist (M1–M8, E1–E13, S1–S28, T1–T…) becomes our acceptance list, renumbered and adjusted for the changes in §3. An option is "done" only when its row passes on staging.
- **Tenant isolation suite** (§9.9).
- **Feature gating suite:**
  - every Online Store endpoint returns 403 when the shop's plan lacks the feature, even with a valid JWT that holds the permission;
  - a downgrade removes the permissions from all roles;
  - an expired override turns the feature off.
- **Payment suite per gateway:**
  - success, fail and cancel;
  - the IPN-before-return race (processed once);
  - an amount mismatch (rejected);
  - a closed browser (reconcile job marks it paid);
  - refund;
  - credentials never present in any response, log or error.
  Gateways are called through recorded sandbox responses in CI, and against the live sandbox in a manual pre-release check.
- **Load test.** The public API at 50 requests/s for one shop and 10 shops at once on staging, to check the single VPS copes. Note that the VPS currently also runs production, staging and the database.

---

## 16. Phases and milestones (online store only; see §25 for the Release 1 plan)

Estimates are in **developer-weeks**, including tests. They are rough until the Phase 0 spikes are done. Two developers working in parallel can roughly halve the calendar time, from Phase 1 onward.

| Phase | Scope | Est. | Release gate |
|---|---|---|---|
| **P0 Foundations** | Website domain zone + Cloudflare for SaaS + Origin CA. **Feature system** (`plan_features`, overrides, `FeatureService`, `@RequireFeature`). **Permission groups** (`module`, `label`) + `online_store.*` keys + default roles. **Fix the plan-change permission bug.** `Store`, `StoreDomain`, `StoreAuditLog`. Menu shell. Public API skeleton + host resolve + signed host header + rate limits. Storefront app scaffold (Next.js 16, Docker, CI, staging deploy). Signed Cloudinary uploads. **Spikes:** strict SSL with custom hostnames; hold-stock path in the sales service; Next.js caching in Docker. | 3–4 | A plan without the feature can't see or call anything. A test shop's subdomain shows a placeholder. A wrong host gives a 404. |
| **P1 Storefront MVP** | `ProductWeb`, pictures, publish/hide, bulk actions, "Not on website yet". Collections & tags web fields. Storefront tabs (Home, Header & menu, Look, About & footer, Chat, Page sections). Draft / preview / publish / versions. Pages: home, shop, product, cart, checkout (COD), track. Quote + order with **stock hold** and expiry. Web orders in Online Orders. Delivery settings. Basic SEO. | 5–6 | **Pilot shop live on a subdomain** with COD. J12 green. S1–S28 and T1–T3 pass. |
| **P2 Domains & full SEO** | Custom domains via Cloudflare for SaaS (UI, poller, primary host, redirects). SEO & Google sub-menu complete. LocalBusiness and breadcrumbs. | 2–3 | A shop on `www.theirshop.com` with a valid certificate. E1–E13 pass. |
| **P3a Payments I** | Payment pipeline (attempts, verify, idempotency, reconcile job, `ONLINE_GATEWAY` method + business report change). Payments settings UI (credentials form, Test connection, "What to give your gateway" box). Staff-assisted setup session. Manual bKash/Nagad. **SSLCommerz**, **bKash**. Refund-to-gateway in Returns. | 4–5 | Sandbox test matrix passes for both gateways. A live ৳10 payment and refund with a pilot merchant. |
| **P3b Offers + Payments II** | Promo codes (`promotions.code`, channel, site ticket) and the Offers tab. **aamarPay**, **ShurjoPay**, **PortWallet**. Courier tracking links. POS alerts. Fake-order controls (block phone, Turnstile). | 3–4 | M1–M5 pass. Sandbox matrix passes for the 3 gateways. |
| **P4 Marketing & Ads** | Consent banner. Pixel + Conversions API with dedup. GA4. UTM capture. Meta ad-account connection (needs Meta app review). Daily snapshots. Overview, Campaigns, Attribution, Profit-by-product tabs. | 3–4, plus Meta review time | M6–M8 pass. |
| **P5 Later** | **Nagad**, **EPS**, **PayStation** (each when a pilot merchant with an account and docs is ready). **Walletmix** if current docs exist. Customer accounts with one-time codes. SMS. More themes. Delivery zones by district. Multi-branch stock picking. | ~1–1.5 per gateway | Same sandbox matrix + a live ৳10 test per gateway. |

**Total to a full v1 (P0–P4, with 5 gateways): about 20–26 developer-weeks.** The remaining gateways (P5) add about 1–1.5 weeks each once docs and a test merchant are available.

---

## 17. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| `*.posbuzz.xyz` clash with the POS app | Shop websites have no address | D1: a separate website domain (§4.2). |
| Strict SSL + custom hostnames gives 526 errors | Custom domains broken | P0 spike on staging before P2. |
| Fake COD orders | Lost delivery costs, stuck stock | Reserve-not-deduct, expiry job, Turnstile, phone block, OTP later. |
| Single VPS capacity | A slow POS when a shop's ad campaign spikes traffic | Cache aggressively, rate-limit the public API, load test. Plan a separate storefront host if traffic grows. |
| Meta app review delays | Marketing tab late | Start Business Verification in P0. P4 is last on purpose. |
| Payment licensing | Legal exposure | Each shop has its own merchant account (§13). Decided. |
| Gateway docs behind merchant logins (Nagad, EPS, PayStation); Walletmix docs not found | Those gateways slip | Build the public-docs gateways first (§13.6). Get docs through a pilot merchant. |
| Gateway IP or domain whitelisting (EPS confirmed; bKash and Nagad reported) | Payments fail for shops that didn't register us | Show the domain and IP to register in the setup box. Keep the VPS outbound IP stable. Offer staff help. |
| bKash token limit (2 grants/hour per app) | A shop's bKash is blocked for 1 hour | Token cache per shop with a database lock. Never grant on every request. |
| Downgraded shops keep Online Store access (existing plan-change bug) | Paid feature leaks | Fixed in P0 (§8.1), with a regression test. |
| One MiMSMS master account for all shops | One shop's bad content gets the account suspended, and every shop's SMS (including OTP and invoices) stops | Route separation, content filter, per-shop kill switch, flagged-content review. Plan a second provider for transactional traffic. |
| MiMSMS requires a whitelisted static IP | Moving servers or adding a host breaks SMS | Keep the outbound IP stable. Whitelist the new IP before any move. Send SMS only from the worker host. |
| We resell more SMS credit than we hold at MiMSMS, or the bundle expires | Shops' paid credit can't be sent | Alert when total shop balances exceed the master balance. Track the expiry date. |
| Bangla content rule makes SMS 2–3× more segments | Higher cost per message for shops | Live segment counter and cost preview. Short templates. Short-link domain. |
| Campaign load slowing the POS | Counter sales slow during big campaigns | Separate worker, Redis queues, round-robin fairness, load test (§20.5). |
| Two-step login locks people out (bad emails) | Support load, lost access | Email confirmation before enforcement. Super-admin reset. Break-glass command. |
| Next.js security release cadence (monthly in 2026) | A vulnerable public app | Pin versions, use Dependabot, and a monthly upgrade slot. The CI audit already fails on high/critical. |
| Scope creep from the Flamingo doc | Delays | Treat Flamingo as the **first pilot shop**, not as the spec owner. Shop-specific wording ("Find Our Nest") is content, not code. |

---

## 18. Decisions

| # | Decision | Status |
|---|---|---|
| **D1** | Website domain for free subdomains | **Decided:** the owner provides a separate domain. Need the name to set up the Cloudflare zone. |
| **D2** | Which plans include the Online Store, and the limits per plan (products, custom domains, gateways, marketing) | **Decided in principle:** not every plan, it is a separate feature (§8). **Open:** which plans, the limits, and the add-on price. |
| **D3** | Web order stock | **Decided:** hold (reserve) until Confirmed. **Open:** release time for unconfirmed orders (suggest 48 h, configurable per shop). |
| **D4** | Which branch fulfils web orders | **Open.** Recommend one fulfilment branch per shop in v1. |
| **D5** | Cloudflare for SaaS billing | **Approved.** |
| **D6** | Meta app and Business Verification under PosBuzz's business | **Open.** Recommend yes, starting in P0. |
| **D7** | Payment gateways | **Decided:** each shop uses its own merchant accounts, enters its own keys and enables the gateway. The webhook URL is shown where needed, and PosBuzz staff can help with setup. Gateways: SSLCommerz, bKash, Nagad, EPS, aamarPay, ShurjoPay, PayStation, PortWallet, Walletmix (§13). |
| **D8** | Web order numbering | **Decided (Q16, built in D-095):** `W-<n>` per shop, counting up from `W-1001`, taken under the same per-shop numbering lock as POS sales; POS numbers (`SAL-…`) are untouched. |
| **D9** | Flamingo: first pilot shop on the platform | **Open.** Recommend yes. |
| **D10** | Gateway order for building (§13.6) | **Open.** Recommend SSLCommerz + bKash first, because they cover most buyers. |
| **D12** | All gateways and wallets in Release 1 | **Decided:** yes. Nagad, EPS and PayStation depend on merchant docs. Walletmix depends on finding current docs. |
| **D13** | Email and SMS in Release 1 | **Decided:** yes. Email via **Resend**. SMS bought from **MiMSMS** and resold as shop credit by super-admin. Masked and non-masked sender IDs are assigned by PosBuzz (§21–§22). |
| **D14** | Two-step login | **Decided:** email code, on by default for super-admins and shop Admins, off by default for others, switchable per user (§21.2). |
| **D15** | Campaigns, automations, digital invoice | **Decided:** in Release 1 (§23–§24). |
| **D16** | Scalability | **Decided:** must scale. Redis + worker + queues + outbox design (§20). |
| **D11** | Support-assisted gateway setup: may PosBuzz staff enter keys for a shop? | **Decided:** yes (§13.4). **Open:** whether written owner consent is needed per session. Recommend a consent checkbox on the support ticket. |

## 19. How this maps to the Flamingo doc

| Flamingo doc | This plan |
|---|---|
| Separate API `apps/api` + `x-pos-key` product sync + "New from POS" drafts | One PosBuzz backend. Products are already there. "Not on website yet" filter. |
| `apps/admin` retired, pages move into the POS | Same. The Online Store menu in `consumer/`. |
| `apps/storefront` (Next.js) for one shop | A multi-tenant `storefront/` for all shops, with host → shop resolution. |
| Single-row settings tables | Every table scoped by `consumer_id`. |
| Own `Product`/`Order`/`Customer`/`Courier`/`Promotion` | Reuse PosBuzz `products`, `sales` (online orders), `customers`, `delivery_partners`, `promotions`. |
| Own media pipeline (480/800/1200/1600 WebP) | Cloudinary transformations (already used by PosBuzz). |
| Permission keys `ecommerce.*.read/write` | `online_store_*` keys in the existing permissions table, plus plan gating. |
| SameSite=Strict cookie shared with a separate API | Not needed: same backend, existing cookie and CORS. |
| Sections 6–8 option specs, section 10 checklist | Kept as the functional spec and acceptance list. |

---

## 20. Scalability architecture

This section applies to everything in this plan: storefront, payments, messaging and campaigns. The goal is that growth is handled by **adding containers or moving pieces to bigger machines, not by rewriting code**.

### 20.1 Processes

| Process | Role | Scales by |
|---|---|---|
| `backend` (API) | HTTP only. Stateless: no in-memory sessions, caches or timers that matter. | More replicas behind nginx (`upstream` with several ports) |
| `worker` (new, same codebase, different entry point) | All background work: sending SMS and email, campaign expansion, automations, delivery-report polling, payment reconciliation, custom-domain polling, stock-hold expiry, scheduled jobs | More replicas. Each queue sets its own concurrency. |
| `storefront` (Next.js) | Public shop websites | More replicas once the Redis cache handler is on |
| `redis` (switch on; PosBuzz already supports `REDIS_ENABLED`) | Job queues (BullMQ), rate limits, Next.js shared cache, short-lived caches (tenant by host, feature flags, gateway tokens) | A bigger instance, later a managed Redis |
| `postgres` | System of record | Vertical first, then PgBouncer, then a read replica for reports and audience queries |

**Why Redis and BullMQ, not a Postgres-only queue:**
- **It protects the shop counter.** A campaign to 100,000 customers creates hundreds of thousands of queue operations. Putting that on the same Postgres that serves POS sales at the counter is the main scalability risk.
- **It already does what we need.** BullMQ gives retries with backoff, delayed jobs, cron-style job schedulers with a time zone, rate limiting per queue and dead-letter handling, without building them ourselves.

**Queues** (each with its own concurrency, retry policy and dead-letter queue):
- `sms.transactional` (highest priority: OTP, invoices, order updates)
- `sms.promotional`
- `email.transactional`
- `email.campaign`
- `campaign.expand`
- `automation.evaluate`
- `dlr.poll`
- `payment.reconcile`
- `domain.poll`
- `stock-hold.expire`
- `webhook.process`

### 20.2 Reliability patterns
- **Transactional outbox.** Business events (`sale.created`, `sale.returned`, `online_order.status_changed`, `customer.created`, `payment.paid`) are written to an `outbox_events` table **in the same database transaction** as the sale. A relay in the worker publishes them to the queues. So a sale never loses its invoice SMS, and an SMS is never sent for a sale that was rolled back.
- **Idempotency everywhere.**
  - Every outbound message has a unique key, for example `invoice:<sale_id>:sms` or `campaign:<id>:<customer_id>`, protected by a unique index.
  - Every payment attempt and automation occurrence works the same way: `automation:<id>:<customer_id>:<occurrence-date>`.
- **Retries.**
  - Provider calls retry with exponential backoff.
  - An SMS call that **timed out** is not blindly retried. MiMSMS has no idempotency key, so the message is marked "unknown" and checked with the delivery-report call.
- **Fairness between shops.** Campaign expansion writes recipients in chunks of 1,000, and the send queue takes chunks round-robin across shops. One shop's 100,000-message campaign can't starve another shop's invoice SMS. Transactional messages are always in a separate, higher-priority queue.
- **Rate limits.** Each provider has a global limit; MiMSMS's real limit is undocumented, so it's configurable and set from what MiMSMS tells us. Each shop has its own limit, and each public endpoint is limited per IP.
- **Kill switches.** Super-admin can pause one shop's SMS, one queue, or all promotional sending instantly. This protects the single MiMSMS master account, which all shops share (§22).

### 20.3 Data growth
- **High-volume tables:**
  - `message_logs` (one row per recipient per message);
  - `campaign_recipients`;
  - `credit_ledger`;
  - `outbox_events`;
  - `payment_webhook_logs`;
  - `store_audit_logs`.
- **Partitioning.** `message_logs` and `campaign_recipients` are **partitioned by month** (native Postgres partitioning via raw SQL migrations; Prisma reads them normally). Old partitions are archived or dropped by a retention policy (suggest 13 months for messages, 30 days for webhook logs, and keeping processed outbox events for 7 days).
- **Indexes.** Every query path is indexed starting with `consumer_id`. Audience queries use keyset pagination, never `OFFSET`.
- **Balances.** A single `credit_balances` row per shop and channel is updated with an atomic conditional update (`UPDATE … SET balance = balance - n WHERE balance >= n`). The append-only `credit_ledger` explains every change. A nightly job checks that the ledger sum equals the balance (a new invariant).
- **Reports.** Campaign and messaging reports read from daily rollup tables (`message_daily_stats`), not from raw logs.

### 20.4 Hosting path (no code changes needed for any step)
1. **Today.** One VPS runs everything; the new `worker` and `redis` containers are added next to the API.
2. **Database first.** When load grows, move Postgres and Redis to their own server or a managed service. Production DB load is the first bottleneck, and the VPS also hosts staging.
3. **More replicas.** Run several API, worker and storefront replicas, with PgBouncer in front of Postgres.
4. **Read replica.** Add one for reports, audience counts and campaign expansion.

### 20.5 Targets to design and load-test against (Release 1)
- **Shops:** 1,000 shops; 200 with online stores.
- **Website traffic:** 50 storefront requests/s peak; p95 under 300 ms from cache, under 800 ms uncached.
- **Orders:** 20,000 web orders/day.
- **SMS:** 500,000 a day, with bursts of 100,000 in a campaign, limited only by MiMSMS throughput.
- **Invoice SMS:** sent within 60 s of a sale (p95).
- **POS isolation:** POS sale latency must not change while a 100,000-recipient campaign is running. This is the key test.

**Observability**
- Queue depth, age of the oldest job, failure rate per queue and per provider.
- MiMSMS master balance and expiry date.
- Resend bounce and complaint rates.
- These are added to the existing Healthchecks, UptimeRobot and Telegram alerts.

---

## 21. Email (Resend) and two-step login

### 21.1 Email provider
**Resend** (owner's choice) is behind an `EmailProvider` adapter, so SES or another provider can be added later without touching business code.
- **Sending domain.**
  - Use one verified domain we control, for example `mail.<our-domain>`, with SPF, DKIM and DMARC.
  - System mail comes from `no-reply@…`.
  - Shop mail to customers uses the shop name as the display name and the shop's email as `Reply-To`.
  - Shops' own sending domains are a later upgrade. Resend's domain limits (10 on Pro, 1,000 on Scale) make per-shop domains a paid-tier decision.
- **Bounces.** A Resend webhook (bounced, complained, delivered) updates a suppression list. We never email a suppressed address again, and admins with a bounced address are flagged to super-admin.
- **Campaign email.**
  - Must carry one-click unsubscribe (`List-Unsubscribe` + `List-Unsubscribe-Post`) and a visible unsubscribe link (Gmail and Yahoo bulk-sender rules).
  - Uses a separate stream or tag from transactional mail, so campaign complaints never affect OTP or invoice delivery.
  - **To confirm with Resend:** that bulk marketing for many shops over their API fits their terms (they also sell a separate contact-priced Marketing product). If not, campaign email moves to SES and transactional stays on Resend.

### 21.2 Two-step login (email code)
Applies to super-admins (`admin/` app) and shop users (`consumer/` app).

**Defaults**

| Account | Default | Who can switch it |
|---|---|---|
| Super-admin | **On** | Super-admins with the `security` permission, for any super-admin |
| Shop **Admin** role users (`roles.is_admin`) | **On** | Super-admin (any shop user); the shop's Admin (their own staff) |
| Other shop users | **Off** | Same as above |

A migration sets the defaults for existing accounts. A super-admin setting can force two-step login on for all Admins (recommended).

**Login flow**
1. `POST /auth/login-superadmin` or `/auth/login-user` checks the password as today. If two-step login is on, it **does not set the session cookies**. It returns `{ twoFactorRequired: true, challengeId }` and emails a 6-digit code.
2. `POST /auth/2fa/verify { challengeId, code }` sets the cookies on success.
3. `POST /auth/2fa/resend { challengeId }` has a 60 s cooldown and allows at most 5 codes per hour.

**Rules**
- Codes are stored hashed and expire in 10 minutes. 5 wrong tries kill the challenge.
- The existing login throttle (5 per minute) also applies to verify.
- Every outcome is written to the access log.
- Optional "Trust this device for 30 days" uses a signed, HttpOnly, per-user device cookie, revoked when the password changes. See question Q10.

**Before enforcing**
- Many existing user emails may be placeholders.
- On first login after release, each Admin confirms their email with a one-time code: "Confirm your email to keep your account secure".
- Accounts whose email can't receive mail are listed for super-admin to fix.
- Enforcement switches on only after that.

**Recovery**
- A super-admin can reset a shop user's email or two-step setting. This is audited and the user is notified.
- A super-admin locked out is reset by another super-admin.
- For the last super-admin, a documented break-glass command on the server (`npm run superadmin:reset-2fa -- --email …`) needs SSH access.

**Later:** authenticator-app codes (TOTP) as a stronger option. Email codes are a good first step but depend on the email account's own security.

This feature doesn't depend on the online store, so it **ships first** (P0).

---

## 22. SMS: MiMSMS reseller and shop credits

PosBuzz buys SMS in bulk from **MiMSMS** with one master account and resells it to shops as **messaging credit**. Super-admin credits each shop. Shops send masked (brand sender ID) and non-masked SMS using the sender IDs PosBuzz assigns.

### 22.1 MiMSMS integration (API v2, `api.mimsms.com/api/V2/…`)

| Use | Endpoint | Notes |
|---|---|---|
| OTP, invoice and order updates (transactional) | `POST /SMS` with `transactionType: "T"` | **One recipient per call.** Bypasses DND. |
| Campaign, same text to many | `POST /SMS` with `transactionType: "P"` or `/OneToMany` | Up to 1,000 numbers per call |
| Campaign, personalised (name, code, link) | `POST /DSMS` | Up to 1,000 `smsData` rows `{MobNumber, Message}` per call (`/OneToMany`: one `Message`, rows of `{MobNumber}`; both verified against the real API 2026-12-14) |
| Delivery status | `POST /DlrApi` with `mobileNumber` + `trackingId` | Pull only, available about 5 min after sending. Polled with backoff for up to 48 h. |
| Master balance | `POST /BalanceCheck` | Includes the balance expiry date. Monitored hourly. |

- **Authentication** is `userName` + `apiKey`, and **our server IP must be whitelisted** in the MiMSMS panel. It is mandatory, and always for OTP traffic. Cloud IP ranges need extra approval. Our VPS has a fixed IP, so keep it stable. Moving hosts means re-whitelisting first.
- Responses give a batch `trxnId`, plus a per-recipient `trackingId`, `sms_Count` (segments billed) and `lang_Type`. We store all of them and treat `sms_Count` as the truth for billing.
- **No Node SDK.** It's a small HTTP adapter behind an `SmsProvider` interface. A second Bangladeshi provider can be added later for failover (§22.6).

### 22.2 Credits (what shops buy and spend)
- **Unit: a BDT money balance** per shop (recommended; see question Q4). Each message debits `segments × price for its route`. The routes:
  - masked transactional;
  - masked promotional;
  - non-masked transactional;
  - non-masked promotional;
  - email.

  This keeps our margin right across MiMSMS's different costs. Public prices: about ৳0.25 for non-masked promotional, ৳0.52–0.60 for masked, plus a ৳0.06 central-platform fee. Transactional rates are not public.
- **Price table** in super-admin: the price per segment per route, with an optional per-plan or per-shop override.
- **Super-admin "Add credit"** to a shop:
  - amount, payment reference (bank, bKash, invoice no.) and note;
  - writes a `credit_ledger` row (`TOPUP`) and raises the balance;
  - can also make adjustments, refunds and **free monthly credit** for plans that include some;
  - the shop sees a statement of every credit and debit.
- **Debit is reserve-then-confirm.**
  1. Before sending, reserve `segments × recipients × price` with an atomic conditional update.
  2. After MiMSMS accepts, confirm using the real `sms_Count`.
  3. Release the reservation if MiMSMS rejects (invalid number, validation error).
  4. **No refund for messages accepted but not delivered** (phone off, etc.), because MiMSMS charges us on acceptance. This must be stated in shop terms, and statuses must say "Sent, not delivered (charged)".
- **Not enough balance.**
  - A campaign is blocked before it starts if the balance can't cover it all. The screen shows "you need ৳X more".
  - Transactional messages (invoice, OTP, order updates) may use a small overdraft (see question Q6) so a shop's invoices don't stop mid-day.
- **Alerts.**
  - The shop gets low-balance alerts by email and in the app.
  - Super-admin gets alerts on the MiMSMS master balance and expiry. Crucially, there is an alert when **total shop balances exceed what we hold at MiMSMS**.
- **Plan gating.** `messaging.sms`, `messaging.email`, `campaigns` and `messaging.monthly_free_credit` are plan features (§8.2).

### 22.3 Sender IDs (masked and non-masked)
- **Super-admin manages a list of sender IDs** that exist on our MiMSMS account:
  - **masked**: a brand name of up to 11 characters, approved per brand;
  - **non-masked**: a numeric sender.
- Super-admin **assigns** sender IDs to shops, with a default for transactional and one for promotional.
- A shared PosBuzz non-masked number can be the default for every shop. Masked IDs belong to one shop only.
- **Masking request flow.**
  1. The shop asks for a brand sender ID in Messaging → Sender IDs and uploads the documents MiMSMS requires: trade licence, NID or passport of the signatory, BIN/TIN, and the signed form.
  2. Super-admin forwards them to MiMSMS, then tracks the status: Requested → Submitted → Approved / Rejected.
  3. Once approved, super-admin adds the ID to the list and assigns it.
  - Optional setup fee (see question Q8).
- A shop can only send from sender IDs assigned to it. This is checked on the server.

### 22.4 Compliance rules (Bangladesh)
These are based on MiMSMS's terms quoting BTRC. To be confirmed with MiMSMS (question Q7).
- **Routes are strictly separate.** The transactional route (T) is only for messages triggered by the customer's own activity: OTP, invoice, order status, due reminders the shop sets as transactional. **Campaigns always use the promotional route (P)**, which respects DND. Putting marketing text on the transactional route risks the master account for every shop, so the system decides the route from the message type, never the user.
- **Language.** BTRC requires A2P promotional SMS in **Bangla**, with English only for brand names, codes and URLs. Templates default to Bangla, and the editor warns on English promotional text.
  - Bangla is Unicode: **70 characters for 1 segment, 67 per segment for longer messages**. English is 160 / 153. One Bangla character or emoji switches the whole message to Unicode.
  - The editor shows a live segment count and cost.
- **Promotional sending hours.** Default 9:00–20:00 Dhaka time, configurable by super-admin within MiMSMS's allowed window. Outside the window, campaigns wait.
- **Opt-out.** Each customer has a per-channel opt-out. Promotional messages are never sent to opted-out numbers. An opt-out link (short link to an unsubscribe page) is appended to promotional SMS where the shop allows it, and to every campaign email.
- **Content checks.**
  - A banned-content keyword filter covers gambling, adult content, political content, fraud and similar categories. Flagged campaigns go to super-admin review.
  - Super-admin can **pause any shop's sending instantly**.
  - Full content logs are kept, because BTRC and MiMSMS may request them.
- **Numbers.** Bangladeshi mobiles only, normalised to `8801[3-9]XXXXXXXX`. International numbers are rejected.

### 22.5 Shop screens (POS → Messaging)
- **Overview:** balance, this month's usage by route, low-balance threshold.
- **Send SMS:** to one customer, a saved segment, or a pasted or uploaded list, now or scheduled. Shows a cost preview first.
- **Templates:** with variables (§23.3), saved per shop, plus system templates for invoice and order updates.
- **Message log:** search by number, status (Queued · Sent · Delivered · Failed (charged) · Rejected (refunded)), campaign and date.
- **Sender IDs:** assigned IDs, plus requesting a masked one.
- **Settings:** automatic messages on or off (digital invoice §24, order status updates, OTP), quiet hours (within platform limits), low-balance alert.

**Super-admin screens**
- MiMSMS account (credentials and master balance).
- Price table, shop credits (add or adjust, statements).
- Sender IDs and masking requests.
- Global and per-shop kill switches.
- Flagged-content review.
- Platform usage and margin report.

### 22.6 Failover
- **A second provider is possible but not instant.** Masking approval is per provider, so the second provider needs its own masking approvals for each brand. Until those exist, failover can only carry non-masked and transactional traffic.
- **Candidates.** SSL Wireless, Alpha SMS, BulkSMSBD, or Infobip (Bangladesh routing unverified). Each adapter is about one week.
- **Release 1** ships with MiMSMS only, plus the adapter interface ready.

---

## 23. Campaigns and automations

A module where a shop runs **one-off, scheduled, recurring and trigger-based** messages to its customers over SMS and email.

### 23.1 Kinds of campaign

| Kind | Example | How it runs |
|---|---|---|
| **One-time** | "Eid sale: 20% off this week" to all customers | Now, or at a chosen date and time |
| **Scheduled period** | Runs between 1–10 Ramadan, sends at 11:00 each day to customers not yet reached | Start and end date, with a send time each day |
| **Recurring** | Every Friday 10:00: "New arrivals this week" | Repeats daily, weekly or monthly, with an advanced cron option, all in the Asia/Dhaka time zone |
| **Automation (trigger)** | 30 days after last purchase: "We miss you, here's 10% off" | Fires per customer when a condition becomes true, and can be limited to a date range |

### 23.2 Automation triggers (Release 1)
- **After a sale:** thank-you, review request, or "come back" after N days. A delay can be set (send 2 hours, 3 days or N days later).
- **Days since last purchase** (win-back or inactivity): N days, once per customer per inactivity period.
- **Days after first purchase** (welcome series).
- **Birthday** (`customers.birthday` already exists): on the day or N days before.
- **Reward points:** points balance reaches X, or points expiring in N days (rewards already exist).
- **Customer due outstanding:** reminder N days after the sale with a due. Transactional route.
- **Online order status changed:** confirmed, out for delivery, delivered. Transactional route.
- **Abandoned checkout** on the website: the phone was entered at checkout, but no order after N hours. Promotional route, needs consent.

**How the engine works**
- Event triggers come from the outbox (§20.2).
- Date-based triggers (birthday, days since…) are evaluated by a daily job per shop at a chosen hour (default 10:00 Dhaka). It uses keyset pagination over customers and indexed date columns, so it scales to large customer bases.
- Each automation and customer occurrence is recorded with a unique key, so nobody gets the same message twice.

### 23.3 Audience (segments)
A filter builder on customer data and behaviour. It shows a **live count and cost estimate** as you build, and segments can be saved and reused.
- **Customer fields:** type, branch, created date, birthday month, has email, opted in.
- **Purchase behaviour:** total spent, number of orders, last purchase date, first purchase date, bought from a category, brand or product, average basket, has due.
- **Rewards:** points balance, tier.
- **Website** (if Online Store): ordered online, abandoned checkout.
- **Lists:** manual and imported lists, CSV upload with a consent checkbox.

**Template variables:**
`{customer_name}`, `{shop_name}`, `{points}`, `{due_amount}`, `{last_purchase_date}`, `{coupon_code}`, `{offer_link}`, `{invoice_link}`, `{unsubscribe_link}`.
- Personalised SMS is sent through MiMSMS `/DSMS` in batches of 1,000.

### 23.4 Offers inside campaigns
- **Link to a promotion.** A campaign can attach a promotion: the existing `promotions` table, plus the new `code`.
- **Unique codes.** It can generate **unique single-use codes per recipient** (`campaign_codes` table, each one linked to the promotion). This lets the shop see exactly who redeemed, at the POS or online.
- **Short tracked links** (`<short-domain>/c/<token>`) count clicks per recipient and open the shop's website or offer page.

### 23.5 Safety and controls
- **Cost and balance check** before sending, which blocks if the balance is short. **Test send** to yourself.
- **Frequency cap:** at most N promotional messages per customer per week (default 2), across all campaigns.
- **Respected automatically:** quiet hours, opt-outs and DND.
- **Running campaigns:** pause, resume and cancel. Cancelling releases unspent reserved credit.
- **Same rules as manual sends:** route separation, content checks and the super-admin kill switch (§22.4).

### 23.6 Reports
- **Per campaign:** recipients, sent, delivered, failed, cost, clicks, codes redeemed, and **sales attributed**. A sale counts as attributed if, within N days (default 7), the customer redeemed the campaign's code or clicked the link and then bought.
- **Per automation:** fires per day, plus the same metrics.
- **Read from daily rollups** (§20.3).

### 23.7 Permissions (Messaging & Campaigns group)
- `messaging.view`, `messaging.send` (one-off SMS/email), `messaging.templates`, `messaging.settings`
- `campaigns.view`, `campaigns.create`, `campaigns.send`
- `messaging.billing` (view the statement)

Like the Online Store, this is its own plan feature and its own permission group (§8).

### 23.8 Data model (summary)
`message_templates`, `segments` (JSON filter definition), `campaigns` (kind, schedule or cron, period, channel, template, promotion, status, approval), `campaign_runs` (one per execution), `campaign_recipients` (partitioned), `automations` (trigger, conditions, delay, window, template, status), `automation_occurrences` (unique per automation, customer and occurrence), `campaign_codes`, `short_links`, `link_clicks`, `customer_channel_prefs` (opt-in or out per channel, source, time), `message_logs` (partitioned), `credit_balances`, `credit_ledger`, `sms_sender_ids`, `consumer_sender_ids`, `masking_requests`, `message_daily_stats`, `outbox_events`.

---

## 24. Digital invoice to the customer's phone

**Shop setting** (POS → Messaging → Settings → Digital invoice):
- On/off; it is on by default only if the shop has a messaging balance.
- Channel: SMS, email or both.
- Which sales:
  - every sale where the customer has a phone;
  - or only customers who agreed;
  - and whether walk-in or no-name sales are excluded.
- Per branch on/off.
- Template (system default, editable).
- Sender ID.
- Also send updated invoice after a **return or exchange** (on/off).

**Flow**
1. **Event.** The sale commits and writes the `sale.created` outbox event.
2. **Message.** The worker checks the setting, balance and opt-out, then creates an **invoice link** and sends the SMS on the **transactional route**. It goes out within 60 s and is idempotent per sale.
3. **Invoice page.** The customer opens `https://<invoice-host>/i/<token>`.
   - The token is random and unguessable (22+ characters, base62) and is not the sale ID.
   - The page shows the invoice with the shop's logo and branding, matching the receipt PDF.
   - It has a **PDF download** (reusing the existing receipt-PDF service), plus payment status and due.
   - It is `noindex` and rate-limited.
   - It updates automatically after returns.
4. **Revocation.** If the sale is deleted, the link shows "This invoice is no longer available".

**Cost-conscious template.** A short English message is 1 segment: `Thanks for shopping at {shop}. Invoice: {link}`. A Bangla version is 2–3 segments. The shop sees the per-SMS cost when choosing; see question Q11 on whether English is allowed on the transactional route.

**Where the invoice page lives.**
- It is a route in the storefront app on the platform's own domain, for example `<storefront-domain>/i/<token>` or a short domain.
- It works for **every shop with messaging**, even shops without the Online Store.
- A short domain keeps SMS shorter and cheaper (see question Q12).

---

## 25. Release 1 scope and phases (replaces §16 for planning)

Release 1 now includes the storefront, **all payment gateways**, wallets, email and SMS, campaigns and automations, the digital invoice, and two-step login.

| Phase | Scope | Est. (dev-weeks) |
|---|---|---|
| **P0 Foundations** | Redis + worker container + BullMQ + outbox + job schedulers. Feature/plan system and permission groups (§8). Plan-change permission bug fix. **Resend email + two-step login (§21).** Signed Cloudinary uploads. Storefront domain, Cloudflare zone and Cloudflare for SaaS. Storefront scaffold. Spikes: strict SSL, stock hold, Next.js cache. | 5–6 |
| **P1 Messaging core** | MiMSMS adapter, credit balances and ledger, super-admin crediting and price table, sender IDs and masking requests, compliance rules, delivery-report polling, message log, shop Messaging screens, **digital invoice (§24)**, order-status SMS. | 5–6 |
| **P2 Storefront MVP** | As P1 in §16: catalogue, publish, theme tabs, cart, COD checkout with stock hold, web orders in Online Orders. | 5–6 |
| **P3 Payments** | Pipeline, settings and staff-assisted setup. Manual bKash/Nagad. **SSLCommerz, bKash, aamarPay, ShurjoPay, PortWallet** (public docs). **Nagad, EPS, PayStation** (as soon as a merchant account and docs are available). **Walletmix** only if current docs exist. Refunds in Returns. | 7–9 |
| **P4 Domains & SEO** | Custom domains, full SEO & Google sub-menu. | 2–3 |
| **P5 Campaigns & automations** | Segments, templates, one-time, period, recurring and automation campaigns, unique codes, short links, approval, frequency caps, reports. Promo codes on the website. | 6–7 |
| **P6 Marketing & Ads** | Consent, Pixel + Conversions API, GA4, Meta ad reports. | 3–4, plus Meta review |

**Total for Release 1: about 33–41 developer-weeks.**
- With **3 developers** working in parallel, that's roughly **3.5–4.5 months**. P1, P2 and P3 can overlap after P0.
- 2FA (in P0) and the digital invoice (in P1) can ship to existing shops early, before the storefront is ready.

**Blocked by outside parties, not by code**
- Nagad, EPS and PayStation documentation (merchant login).
- Walletmix docs.
- MiMSMS answers (Q7).
- Meta app review.

## 26. Questions for the owner

Each question shows my recommendation in brackets, so you can just answer "yes" where you agree.

**Business and pricing**
1. **Q1 Storefront domain.** What is the domain for shop websites? Also: a short domain for invoice and campaign links (e.g. `pbz.bd`), or the same domain? *[A short one saves SMS segments.]*
2. **Q2 "Wallet system".** What does this mean?
   - (a) mobile wallets as payment methods (bKash, Nagad), which are already covered;
   - (b) the shop's messaging balance, which is designed in §22;
   - (c) a **customer wallet** or store credit that shoppers can top up and spend online and in-store;
   - (d) something else?
3. **Q3 Plans.** Which plans get Online Store, Messaging and Campaigns? What are the limits (products, custom domains, gateways)? Any free SMS each month? Prices of the add-ons?
4. **Q4 Credit unit.** Sell messaging as **BDT balance** (each SMS debits by route and segment) or as **SMS count**? *[BDT balance.]* What are your selling prices per segment for masked/non-masked × transactional/promotional, and for email?
5. **Q5 Top-up.** Do shops pay PosBuzz offline (bank or bKash) with super-admin adding credit by hand in Release 1? Or do you also want self-serve top-up through PosBuzz's own SSLCommerz or bKash? *[Offline in Release 1, self-serve later.]*
6. **Q6 Overdraft.** Allow a small negative balance for invoice, OTP and order-update SMS so they never stop mid-day? *[Yes, up to ৳50.]*

**MiMSMS and compliance**

7. **Q7 MiMSMS account.** Do you already have the account? Can you ask MiMSMS:
   - (a) reseller terms and transactional/OTP rates;
   - (b) whitelisting our VPS IP;
   - (c) API rate limits and whether a delivery-report webhook exists;
   - (d) the allowed promotional hours and DND/opt-out rules;
   - (e) whether short **English** transactional SMS (invoice link) is allowed or must be Bangla;
   - (f) masking approval steps, time and cost?
8. **Q8 Masking.** Shops send their documents through PosBuzz and we submit them to MiMSMS: OK? Do you charge a masking setup fee?

**Email and two-step login**

9. **Q9 Email.** Shop emails to customers go from our shared domain with the shop's name and reply-to. Shop-owned sending domains come later: OK? Which domain should be the sending domain?
10. **Q10 Two-step login.**
    - (a) Who can turn it off for a shop Admin: only super-admin, or the shop's Admin too? *[Super-admin only for Admins; the shop Admin for their staff.]*
    - (b) Offer "Trust this device for 30 days"? *[Yes.]*
    - (c) Force it on for all super-admins with no off switch? *[Yes.]*

**Digital invoice and campaigns**

11. **Q11 Invoice SMS.**
    - (a) Send for every sale with a phone number, or only for customers who agreed? *[Every sale with a phone, shop can turn off.]*
    - (b) How long should invoice links work? *[2 years.]*
    - (c) Is the invoice SMS charged to the shop's balance like any other SMS? *[Yes.]*
12. **Q12 Campaign defaults.**
    - (a) Promotional hours 9:00–20:00. *[Yes, until MiMSMS confirms.]*
    - (b) At most 2 promotional messages per customer per week. *[Yes.]*
    - (c) An approval step before sending, optional per shop. *[Yes.]*
    - (d) Opt-out link in promotional SMS. It costs characters, so should it be always on or the shop's choice? *[Shop's choice for SMS, always on for email.]*

**Earlier open items**

13. **Q13 Fulfilment branch.** One fulfilment branch per shop for web orders in Release 1. *[Yes.]*
14. **Q14 Meta.** Meta app and Business Verification under PosBuzz's business. *[Yes, start now.]*
15. **Q15 Flamingo.** Flamingo as the first pilot shop. *[Yes.]*

**Team and infrastructure**

16. **Q16 Team.** How many developers, and is there a target launch date? I'll turn §25 into a dated schedule.
17. **Q17 Infra.** OK to switch on Redis and add a worker container on the current VPS now? Is there budget to move the production database and Redis to their own server when load grows? *[Yes; plan the move before Release 1 launch traffic.]*
18. **Q18 Merchant accounts.** For gateway testing, can you get sandbox or merchant access (or a pilot shop's) for Nagad, EPS and PayStation? Do you have a contact at Walletmix?

## 27. Owner answers (29 Nov, 17:13) and code-first delivery

### 27.1 Answers recorded
| Topic | Answer | Effect on the plan |
|---|---|---|
| Storefront domain (Q1) | **`posbuzz.com`** (production) and **`posbuzz.duckdns.org`** (staging), D-139; was `posbuzz.com` | Shops get `<shop>.posbuzz.com`. The Cloudflare for SaaS CNAME target is `customers.posbuzz.com`. The invoice and short links default to `posbuzz.com/i/…` and `/c/…`. A separate short domain is optional later. |
| "Wallet system" (Q2) | **bKash / Nagad** as payment methods | No customer store-credit wallet in Release 1. |
| Gateway order | **bKash and SSLCommerz first** | P3 builds the pipeline + bKash + SSLCommerz first. The rest follow (§13.6). |
| Plans (Q3) | **Enterprise gets everything.** Plan features are dynamic, so they can be added to any plan later or to a new plan. | The seed gives the existing `Enterprise` plan every new feature (`online_store`, `messaging.sms`, `messaging.email`, `campaigns`, all limits unlimited). Super-admin adds features to other plans from the plan editor. No plan logic is hard-coded. |
| SMS pricing (Q4) | **Dynamic** | The super-admin price table (route × segment, BDT) with per-plan and per-shop overrides is the only pricing source (§22.2). There are no prices in code or the seed (the seed uses 0 placeholders). |
| Top-up (Q5) | **Offline for now** | Super-admin "Add credit" with a payment reference. Self-serve top-up later. |
| MiMSMS account (Q7) | **Later** | Build against the documented API v2 with a mock. Live test when the account exists. |
| Team (Q16) | **Only us** | One developer with AI help. Phases run one after another (§27.3). |
| Deployment | **Code first; deploy at the end** | All infrastructure (domain, Cloudflare, Redis on the VPS, worker container, nginx) moves into a final deploy phase. Everything is built and tested locally and in CI first. |

### 27.2 Code first: how we build and test without accounts or infrastructure
- **Local multi-tenant dev.**
  - Storefront hosts use `*.localhost`, for example `rupkotha.posbuzz-store.localhost:3003`. Browsers resolve `*.localhost` to 127.0.0.1, so no DNS is needed.
  - Custom domains are tested with entries in `/etc/hosts`.
  - The custom-hostname flow is tested against a **mock Cloudflare API**.
- **Local stack.** `docker-compose.e2e.yml` and `docker-compose.test.yml` gain `redis`, and a `worker` process is started from the same backend image. A local mail catcher (Mailpit) receives Resend-shaped mail in dev.
- **Mocks first, then sandboxes, then live.**

| Provider | CI / unit tests | Local manual testing | Live test (end) |
|---|---|---|---|
| bKash | Recorded responses + a mock server implementing grant, refresh, create, execute, query, refund, including the 2-grants/hour limit and timeouts | bKash public sandbox (`tokenized.sandbox.bka.sh`) | Pilot merchant, ৳10 + refund |
| SSLCommerz | Recorded responses + mock session, validation and refund | SSLCommerz self-serve sandbox (test card and OTP) | Pilot merchant |
| MiMSMS | Mock server for `/V2/SMS`, `/DSMS`, `/OneToMany`, `/DlrApi`, `/BalanceCheck`, including `sms_Count`, `error_Data`, the nested `success_Data` quirk, timeouts | Mock server (no account yet) | When the account exists |
| Resend | `EmailProvider` fake + webhook fixtures | Mailpit, or a Resend free-tier test domain | Real domain at deploy |
| Cloudflare for SaaS | Mock custom-hostname API (pending → active, failure states) | Mock | `posbuzz.com` at deploy |

- **Contract tests** run every adapter against both its mock and (when credentials exist) its sandbox. The same test file is used, so mock drift is caught.
- **Quality gates** are unchanged: test IDs, service-coverage, contracts, coverage ratchets, invariants, e2e journeys. A new e2e journey **J12** covers a web order and **J13** a campaign + invoice SMS, both against mocks.

### 27.3 Build order (code first; one developer + AI)

| Step | Scope | Est. (weeks) | Ships to shops before the storefront? |
|---|---|---|---|
| 1 | **Foundations in code:** Redis + worker + BullMQ + outbox (local); feature system (`plan_features`, overrides; Enterprise gets all); permission groups; plan-change bug fix; signed Cloudinary uploads | 3–4 | Bug fix and signed uploads: yes |
| 2 | **Email (Resend adapter) + two-step login** (2a adapter, 2b backend, 2c frontend + J22 e2e: done on `feat/online-store`, local only) | 2 | Yes |
| 3 | **SMS core:** MiMSMS adapter + mock; credit balances and ledger; super-admin price table and crediting; sender IDs and masking requests; compliance rules; delivery reports; message log; shop Messaging screens (**3a done on `feat/online-store`, local only, backend only:** adapter + mock, credits and ledger, price table, crediting, kill switches, send pipeline; **3b done, same branch, backend only:** sender IDs and shop assignment, masking requests with the setup fee through the ledger, compliance (opt-outs, 2 promo per customer per week, banned-content review, platform sending window off by default), delivery-report poll and stuck-message sweep, message log with daily stats and retention, hourly master-balance monitor, nightly ledger check, per-provider rate limit; **3c done, same branch, local only: Step 3 is complete.** The shop send endpoint (`POST /consumer/messaging/sms/send`), the shop Messaging screens (credit and history, send with live counter and cost preview, message log, sender IDs and masking request with document upload, compliance settings, low-balance banner), the super-admin Messaging screens (credit with audit, prices and special prices, sender IDs and masking review, content review, kill switches, sending window, master monitor, free-credit run) and the SMS e2e (**J23**; J13 was already taken by an older journey). **Not built:** STOP-reply and unsubscribe-link intake (needs an inbound feed and the Step 5 unsubscribe page); see D-086) | 4–5 | Yes, once the MiMSMS account is live |
| 4 | **Digital invoice by SMS/email** (**done on `feat/online-store`, local only:** settings (on/off, SMS, email or both, walk-in, per branch, own text, sender, update after a return), `sale.created` and `sale.returned` events, one transactional SMS per sale (`invoice:<sale_id>:sms`) that stops at zero, mail variant, unguessable 24-character link valid 2 years, public page `/i/<token>` with PDF, payment and due, updates after returns, `noindex`, rate limit, revoked when the sale is deleted, the Messaging → Digital invoice screen and Resend invoice on a sale, and the e2e **J24**. The page is served by the API at `INVOICE_BASE_URL`; Step 5 or a short domain changes only that value. **Not built:** "only customers who agreed" (no consent field on customers); see D-087) | 1–2 | Yes |
| 5 | **Storefront MVP:** catalogue, publish, theme tabs, cart, COD checkout with stock hold, web orders in Online Orders, basic SEO (on `*.localhost`) (**5a done on `feat/online-store`, local only, backend only:** the data model and migration, the Online branch (`branches.is_online`, free of the branch limit), `sales.stock_mode`, the store created and suspended with the plan feature, `/consumer/store` settings, publish, unpublish and online-branch routes, signed host resolution `GET /public/store/resolve`, INV-14W, INV-15, INV-16; see D-088. **5b done, same branch, local only:** the hold-then-deduct stock lifecycle in the Online branch, returns and delete/restore guards, the hold-expiry job (needs the worker), INV-18 and the Stock held / Hold expired badges; see D-089, which lists what from §27.10 to §27.12 is not built yet (reports, due and points from Confirmed; restricted status paths; POS branch switch). **5c done, backend only (D-090):** the public catalogue (categories, tags, products, product page, sitemap data, slug redirects), the cart quote and the `resolve` media map, contract in `storefront-api.md`. Product publishing (routes and POS screens) is not part of it. **Confirmed-sales rule done, same branch, local only (D-091):** online orders of the Online Store count in reports, dashboard, due and points from Confirmed, cancellations come off in their own period (C7, C8, §27.11), INV-21, INV-22 and the POS switch to the Online branch (§27.10 decision 4). **For the owner to confirm:** the rule applies to hold-then-deduct orders only; shops without the Online Store count online orders when saved, as before. **5e storefront app done, same branch, local only (D-092):** `storefront/` with home, catalogue, category, tag, search, product, cart, checkout with the server quote, about, closed and not-found pages and basic SEO on `*.localhost`; ordering switched off until 5c-2; not in any deploy. **Product publishing and store management done, same branch, local only (D-093):** publish routes and POS screens, website price, pictures through the signed flow, slugs with redirects, collections, the default store roles, the settings screen (with hold expiry) and all theme tabs with draft, publish and versions. **Web orders and tracking done, same branch, local only (D-095):** `POST /public/store/orders` and `GET /public/store/orders/track`, server-side pricing, `W-` numbers, hold on the Online branch, COD, customer found or created by phone, blocked phones (with a POS list), idempotency key, per-visitor, per-phone and per-shop limits, a mockable Turnstile adapter (off until its secret is set), the `online_order.placed` event, the order form and success page, the tracking page and journey J26; the Online Orders screen shows web orders. **Next:** the order-status messages (Step 7 automations), the Turnstile widget and the optional phone code, tracking data to the ad platforms (Step 10), then Payments (Step 6); still unbuilt from §7: domain, payments, couriers, alerts, SEO & Google and Marketing tabs, bulk category/tag, preview token) | 6–7 | — |
| 6 | **Payments I:** pipeline, settings, staff-assisted setup, manual bKash/Nagad, **bKash**, **SSLCommerz**, refunds in Returns (**done on `feat/online-store`, local only, against mocks (D-096):** payment pipeline with verify-then-record, sealed credentials, Payments screen, manual bKash/Nagad with staff verify, bKash and SSLCommerz adapters with mock servers, reconcile job, refunds in Returns, support session. **Not yet:** a live pilot payment, the real sandboxes, the super-admin screen for support, asynchronous refund confirmation) | 4–5 | — |
| 7 | **Campaigns & automations** + promo codes (**done on `feat/online-store`, local only, D-094:** templates, saved audiences with a live count and cost, one-time, period and recurring campaigns, automations for the Release 1 triggers, unique and shared promo codes redeemed inside the sale, short tracked links and the unsubscribe page, stop at zero, cancel gives credit back, reports with attribution, the Messaging screens and J25. **Email campaigns done later (D-112)**, with an optional monthly email allowance per plan (D-120). **Not built:** web-checkout promo box and abandoned checkout (5c-2), points-expiring, rollup tables, `/DSMS` batching; see D-094) | 6–7 | Yes (campaigns work for POS customers too) |
| 8 | **Custom domains & full SEO** (against the Cloudflare mock) (**done, local only, D-097:** connect/check/primary/remove with plain-word states, super-admin switch-off, SEO & Google settings, LocalBusiness, preview link, storefront cache clearing, J28. **Not built:** SEO health score, keywords and Google tools tabs; the SSL-mode spike and nginx belong to Step 11) | 2–3 | — |
| 9 | **Payments II:** aamarPay, ShurjoPay, PortWallet, EPS (**done on `feat/online-store`, local only, against mocks (D-099):** four adapters behind the same pipeline, settings forms from the required fields, a mock server each, ShurjoPay and EPS token cache, PortWallet pending refunds, J30. **Not built / unverified:** refunds for aamarPay, ShurjoPay and EPS (no verified refund API); EasyPayWay skipped (no docs); every gateway fact marked in D-099 as an assumption for the live pilot.) PayStation follows (D-103: built from its official documentation, checked by hand against its real sandbox; failed words, IPN and live unverified). Then Nagad when docs and an account exist. Walletmix if its docs exist. | 3–4, plus ~1–1.5 per gated gateway | — |
| 10 | **Tracking & attribution** (Pixel, Conversions API, GA4, Sales by campaign; no Meta app) (**done, local only, D-098:** consent banner, Pixel and GA4 with consent only, UTM and click-id capture, server Purchase through the outbox with one stable event id, Connect Pixel & GA4 and Sales by campaign screens, J29. **Not built:** ad spend, ROAS, real Meta test) | 2 | — |
| 11 | **Deploy:** domains decided (D-139), Cloudflare zone + Cloudflare for SaaS + Origin CA, Redis + worker on the VPS (or a separate host), nginx, IP whitelisting at MiMSMS, bKash and Nagad, live tests with pilot merchants, load test (§20.5), staging → production (**Preparation done, local only, nothing run on a server:** the compose services, `deploy.sh` and the workflow jobs, off by default, the nginx files, env templates and the runbook in `docs/OPERATIONS.md` section 8; the purchases, DNS, certificates, IP registrations and pilots in that section are the owner's steps.) | 2–3 | — |

**Totals.** About **37–47 weeks** of single-developer time for everything. Branch assignment at confirmation adds about 1 week to Step 5, and the Meta reports removed save about 2 weeks. Steps 1–4 (about 10–13 weeks) already give existing shops two-step login, SMS credits and the digital invoice, even before the storefront is done.

Steps 1, 2 and 4 don't need any outside accounts. Step 3 is fully buildable against the mock, and only its live test waits for MiMSMS.

### 27.4 Owner answers to the remaining questions (29 Nov, 17:28)

| # | Question | Answer | Effect |
|---|---|---|---|
| Q6 | SMS overdraft | **Stop at zero.** No overdraft for any message. | Invoice, order-update and OTP SMS stop when the balance is 0, and the message log shows "Not sent: no balance". Low-balance alerts start at a configurable threshold (default ৳100). Two-step login codes go by **email**, so logins never depend on SMS credit. |
| Q8 | Masking setup | Yes: documents are uploaded in PosBuzz and super-admin submits them. The fee is a dynamic price, default 0. | §22.3 as designed. |
| Q9 | Email sender | Yes: `store@posbuzz.com` (D-139; was `mail.posbuzz.com`), shop name as sender, shop's email as reply-to. | §21.1. |
| Q10a | Who switches two-step login | **Every user can turn their own on or off.** | A switch in each user's own Profile → Security, which needs the password plus a fresh email code to change. Admins can also set it for their staff (permission `users`). |
| Q10b | Trust device for 30 days | Yes | §21.2. |
| Q10c | Super-admins | Always on, no switch | §21.2. |
| Q11 | Digital invoice | Every sale with a phone (the shop can turn it off); links valid 2 years; charged like any SMS | §24. |
| Q12a | Promotional hours | **Any time the shop chooses.** | No platform time window by default. Super-admin keeps a **platform-level switch** for a sending window, off by default. It is only turned on if MiMSMS or BTRC enforce one, because otherwise operators may drop the messages or suspend the shared account. Confirm with MiMSMS when the account exists. |
| Q12b | Frequency cap | Yes: 2 promotional messages per customer per week by default, and the shop can change it | §23.5. |
| Q12c | Campaign approval step | **No.** Anyone with the permission sends directly. | The approval step is removed from §23.5. `campaigns.approve` is dropped, and `campaigns.send` controls sending. |
| Q12d | Opt-out link | Yes: the shop chooses for SMS, always on for email | §22.4. |
| Q13 | Fulfilment branch | One per shop | §6. |
| Q14 | Stock for web orders | **Yes (48 h hold), and stock must not be deducted at confirmation. It is deducted at Out for delivery.** | See 27.5. |
| Q15 | Pilot | Flamingo first | — |
| Q17 | Meta app | The owner asked why it is needed | See 27.6. |
| Q18/19 | Test accounts | **Test accounts will be available. Start with SSLCommerz and bKash.** | Step 6. |
| Q20 | Hosting | Redis and the worker on the VPS at deploy; move the DB when needed | Step 11. |
| Q21 | Start coding | **The owner will say when.** | No code changes until then. |
| Q16 | Web order numbering (`W-` prefix) | Yes (§27.7); built as `W-1001`, `W-1002`… per shop (D-095) | Done. |

**Permissions everywhere.** Every new screen, action and endpoint in this plan has its own permission key, checked on the server, grouped per module (Online Store, Payments, Messaging, Campaigns, Security) and limited by the plan's features (§8). There are no actions without a permission key.

### 27.5 Stock for online orders: hold, assign branch at confirmation, deduct at Out for delivery

> **Superseded by §27.9 (Online branch), decided 29 Nov 17:48.** The branch picker, shop-level holds (`online_stock_holds`) and "branches that sell online" below are no longer part of the design. They are kept only for history.

**Decided (29 Nov, 17:34)**
- The rule applies to **all online orders**, both from the website and created by staff in the POS.
- **The branch is chosen by staff when they confirm the order**, not fixed per shop.
- Many branches won't have every product, so the confirm screen helps staff pick a branch that does.

**Where stock is held at each stage**

| Status change | Stock effect |
|---|---|
| **Order placed (PENDING)**, no branch yet | **Shop-level hold.** A row in the new `online_stock_holds` table (`consumer_id`, `variant_id`, `sale_id`, `qty`, `expires_at`). No batch is touched, because there's no branch yet. Website availability = sellable stock across the **branches that sell online** − open shop-level holds. This stops two customers buying the last unit at the same time. |
| **CONFIRMED** (staff picks the branch) | **Branch hold.** For each line, check the chosen branch's sellable stock (D-077 rule) ≥ quantity, then move the hold onto that branch's batches, oldest first (`reserved_quantity += qty`). The shop-level hold is deleted in the same transaction. If any line is short, confirmation is refused for that branch, and the screen shows which branches can cover it. |
| PROCESSING, READY | Still held on the branch. Nothing deducted. |
| **Branch changed** before Out for delivery | Release the hold in the old branch and hold in the new one, in one audited transaction. Refused if the new branch is short. |
| **OUT_FOR_DELIVERY** | **Deduct** from the held batches: `quantity -= qty`, `reserved_quantity -= qty`. Recorded in `sale_item_batches` and the inventory audit log. |
| DELIVERED | No stock change. The COD and delivery-partner accounting runs (existing). |
| **CANCELLED** before confirmation | Delete the shop-level hold. |
| **CANCELLED** after confirmation, before Out for delivery | Release the branch hold. |
| **CANCELLED or RETURNED** after Out for delivery | **Restock** into the batches the order came from, using the existing return logic for the assigned branch. |
| PENDING for more than 48 h (per-shop setting) | Shop-level hold released automatically. The order is marked "Hold expired" for staff. It can still be confirmed if stock allows. |
| Moving a status backwards (e.g. Out for delivery → Ready) | The deduction becomes a hold again, as one audited correction. |

**Confirm screen (POS → Online Orders → Confirm)**
- A branch picker lists the branches that sell online. Each shows **"Has everything"** or **"Short: 2 items"**, with stock per line.
- The best branch is pre-selected: the one that has everything, then nearest by delivery area if set, then the main branch.
- If no single branch has everything, staff can:
  - (a) start an **Inventory Transfer** (existing) to bring stock to one branch, then confirm;
  - (b) edit the order (remove or replace a line, which needs the existing `sales` permission);
  - (c) cancel.
  - Splitting one order across branches is a question (Q22).

**Settings**
- **Branches that sell online** (multi-select; warehouses can be included). Website stock counts only these branches.
- **Take stock out at:** Out for delivery (default) or Confirmed.
- **Hold expiry:** default 48 h.

**Safety rules**
- **Never negative.** Holds and deductions use conditional updates (`WHERE quantity - reserved_quantity >= qty`, and `WHERE reserved_quantity >= qty AND quantity >= qty`). A failure refuses the status change with a plain message.
- **New invariants.**
  - **INV-17:** every batch has `0 ≤ reserved_quantity ≤ quantity`.
  - **INV-18:** branch-held quantity of open confirmed online orders equals the reserved quantity they caused.
  - **INV-19:** shop-level holds exist only for PENDING orders.

**Existing online orders and data**
- `sales.branch_id` is required today. A web order is created with the shop's **default online branch**, the main branch unless set, and a new `branch_confirmed = false`. Confirmation sets the real branch and `branch_confirmed = true`.
- Reports must not attribute unconfirmed orders to a branch (question Q23).
- Staff-created online orders get a branch picker at confirmation too. If the staff member already knows the branch, they can confirm straight away.
- **Migration.** Open online orders created before the release already had stock deducted. They get `stock_mode = LEGACY_DEDUCTED` and keep their old behaviour until they close. New orders use `HOLD_THEN_DEDUCT`. No stock is moved by the migration.
- **Touches heavily tested code.** This changes `sales.service` and D-077 behaviour, and adds a new decision record (D-078) to SYSTEM.md. Every change in status handling gets characterization tests first, and the business report checks are rerun in the Dhaka and New York time zones.

### 27.6 Meta: no PosBuzz app, no ad-spend import (decided)
- **Dropped:** ad-spend import (`ads_read`), the Meta app, Business Verification, `CampaignSnapshot`, and the Campaigns / Overview ad-spend numbers.
- **Kept (no Meta app needed):**
  - **Meta Pixel and Conversions API** with the shop's own Pixel ID and token;
  - **GA4** with the shop's own ID;
  - **store-side attribution**: UTM tags and click IDs saved on each order;
  - a **"Sales by campaign"** report from the shop's own orders: orders, sales, profit per `utm_campaign` and source.
- The Marketing & Ads sub-menu becomes **Tracking & Attribution**: Connect Pixel / GA4, Sales by campaign, Profit by product.

### 27.7 Other answers (29 Nov, 17:34)
- **Q16 web order numbering:** yes, the same sequence as POS sales with a `W-` prefix on website orders.

### 27.9 Decided (owner's idea, 29 Nov 17:43, confirmed 17:48): a dedicated Online branch

**How stock reservation works today** (from the code):

| Sale type | When stock moves |
|---|---|
| Normal POS sale | **Taken out at once** when the sale is saved (`takeAvailableStock`, audit `SALE_OUT`) |
| **Delivery-later sale** (`is_delivery_later`) | **The only case that reserves.** At save, `reserveAvailableStock` holds the batches (`reserved_quantity += qty`). "Complete delivery" takes it out (`quantity -= qty`, `reserved_quantity -= qty`). "Cancel delivery" releases the hold. Deleting a pending delivery-later sale releases it too. |
| **Online order** (`is_online_order`) | **Taken out at once at creation**, the same as a normal sale. Changing the online status (Confirmed → Delivered, **Cancelled, Returned**) **does not move stock at all**. It only updates the delivery-partner ledger and payments. Stock comes back only through the Returns screen or by deleting the sale. |

**Gap in the current system.** An online order marked **Cancelled** or **Returned** on the Online Orders screen stays out of stock unless staff also do a Return or delete the sale. The new flow fixes that.

**The proposal**
- Turning the Online Store feature on creates a branch, **"Online"** (`branches.is_online = true`). The shop can rename it, or point it at an existing branch such as its warehouse.
  - It does **not** count against the plan's `max_branch` limit.
  - One online branch per shop.
- **The website sells only the Online branch's stock.** A product shows as in stock when the Online branch has sellable stock (D-077 rule). To sell something online, the shop **moves stock into the Online branch with the existing Inventory Transfer**.
- The POS can show a "**Needs transfer**" list: published products with zero or low stock in the Online branch, with a one-click "Create transfer" pre-filled from the branch that has the most.
- **All online orders** (web and staff-created) use the Online branch. No branch picker is needed at confirmation.

**Stock flow** (built on the existing delivery-later helpers, `reserveAvailableStock` / `takeAvailableStock` / release):

| Status | Stock in the Online branch |
|---|---|
| Placed (PENDING) | **Held** (`reserved_quantity += qty`), oldest batch first |
| CONFIRMED / PROCESSING / READY | Still held |
| **OUT_FOR_DELIVERY** | **Taken out** (`quantity -= qty`, `reserved_quantity -= qty`), audit `SALE_OUT` |
| DELIVERED | No change |
| CANCELLED before Out for delivery | Hold released |
| CANCELLED or RETURNED after Out for delivery | Restocked to the same batches in the Online branch |
| PENDING more than 48 h | Hold released automatically (setting) |

The never-negative conditional updates and invariants INV-17/18 still apply. INV-19 and the `online_stock_holds` table are **no longer needed**.

**Why this is better than picking a branch at confirmation**
- **It reuses what exists.** Holds, deductions, transfers, audit and branch reports are all existing code paths. It's less new code and fewer new failure modes.
- **No overselling.** Online stock is set aside, so a counter sale can't take the unit a website customer just bought, and the website can't sell what the counter needs.
- **Reports are clean.** Online sales sit under one branch, with no "branch not yet confirmed" state, which removes most of Q23's complexity.

**Costs and how to handle them**
- **Transfer work.** The shop must move stock into the Online branch. This is made easy with the "Needs transfer" list, bulk transfer, and an optional "auto-refill" later.
- **Physical location.** If online stock physically sits in a store, staff pick from that store but the system shows it in the Online branch. The batch `location` field (e.g. "Shop 2, rack A") can show where it really is.
- **Supersedes §27.5's branch picker.** The confirm screen just confirms. The "branches that sell online" setting is replaced by "the Online branch".

**Migration.** Existing open online orders keep their old behaviour (`stock_mode = LEGACY_DEDUCTED`). New ones use the Online branch.

**Decided: adopted.**
- A new "Online" branch is created by default when the feature turns on, with the option to use an existing branch instead.
- **Stock is never reduced at Confirmed.** It is held from placement and taken out only at **Out for delivery**. This is fixed behaviour, not a setting, so the "Take stock out at: Confirmed" option is dropped.
- **Q22 (split orders across branches) is no longer needed**, because all online stock lives in one branch.

### 27.8 Still open
- **Q22 Split orders.** ~~No longer needed (§27.9).~~ If no single branch has every item, can an order be **split** into two shipments from two branches (two child orders)? Or does staff always transfer stock first? *[No split in Release 1: transfer or edit. Split later.]*
- **Q23 When an online order counts as a sale in reports.** Today, a staff-created online order is a normal sale from the moment it is created, and reports only exclude `payment_status = CANCELLED`. So a pending, never-delivered order counts in sales. With hold-then-deduct, should online orders count in sales/branch reports from: (a) placed (today's behaviour), (b) **Out for delivery**, when stock leaves, or (c) Delivered? *[(b). Cancelled-before-dispatch orders never count. Money is still counted when received, as today.]*

### 27.10 Decided 29 Nov 17:52: reports, delivery-later, and how the two flows must not collide

**Decisions**
1. **An online order counts as a sale when its status becomes Confirmed.** A new `confirmed_at` column is the date used for sales reports. Orders that are Pending or cancelled before confirmation never count. *(Built as D-091 for hold-then-deduct orders only, pending the owner's confirmation; a `sale_revenue_periods` row per counted spell keeps past periods unchanged.)*
2. **Delivery-later stays exactly as it is today.** It reserves at save, takes stock out on "Complete delivery", and releases on "Cancel delivery".
3. **Online order and delivery-later are mutually exclusive.** When "This is an Online Order" is ticked, the "Deliver products later" box is hidden, and the API rejects a sale with both flags.
4. **An online order must use the Online branch.** In the POS, ticking "This is an Online Order" switches the sale's branch to the Online branch. The API rejects an online order on any other branch.

**Where the two flows collide today (found in the code) and the fix**

| # | Collision | Today | Fix |
|---|---|---|---|
| C1 | **Both boxes can be ticked together.** The POS form (`add-sales/index.tsx`) shows both checkboxes, and the API (`create-sale.dto.ts`) accepts both. | The sale gets two separate status systems (`delivery_status` and `online_order_status`) that can disagree. Cancelling the online order leaves the delivery-later reservation held forever. Marking it Delivered on Online Orders records the COD payment, but the stock stays reserved until someone also clicks "Complete delivery". | Decision 3. A migration report lists any existing sales with both flags, so they can be closed by hand. |
| C2 | **Both flows use the same `reserved_quantity` on batches.** | Fine while a sale is only one type. If a sale were both, the new "take out at Out for delivery" and "Complete delivery" would each try to take the same stock out. | Decision 3. Plus invariant **INV-20**: no sale has both `is_online_order` and `is_delivery_later`. |
| C3 | **Returns on stock that never left.** `return.service` puts returned items back with `quantity += n` and has **no check** that the sale's stock was actually taken out. | A return on a **pending delivery-later** sale adds stock that never left (example: quantity 10, reserved 2, return 2 → quantity 12, still reserved 2, so 2 phantom units). The returns page doesn't block it either. **This is an existing bug.** | Block Returns for a delivery-later sale until it is Delivered, and for an online order until it is **Out for delivery**. Before that, the right action is Cancel, which releases the hold. Message: "This order hasn't left the shop yet. Cancel it instead of returning it." Regression test included. |
| C4 | **Online status Cancelled or Returned doesn't move stock** (`order-update.ts` only syncs the delivery-partner ledger and payments). | Cancelled online orders stay out of stock unless staff also do a Return or delete the sale. | New flow (§27.9): Cancelled releases the hold or restocks, depending on whether the order went out. Returned restocks. Each stock move runs in the same transaction as the status change. |
| C5 | **Delete and restore** release a pending delivery-later reservation, but only know the delivery-later states. | — | Add the online states: deleting a held online order releases the hold; deleting a dispatched one restocks; restoring re-applies the matching state, or is refused if the stock is gone. |
| C6 | **Reports count from Confirmed, but stock leaves at Out for delivery.** | Between Confirmed and Out for delivery, the items count as **sold** (sales and cost) but are still in **inventory value**, because View Inventory includes reserved stock. Delivery-later already behaves the same way today, so this is consistent. | Accept it, and show the gap explicitly: inventory screens show "Reserved for confirmed online orders: ৳X", so stock value is never misread. |
| C7 | **Cancelled after Confirmed.** | — | The order was already in sales, so cancelling removes it from sales **in the period it is cancelled**, the same way returns reduce sales in the return period today. A closed month's report doesn't change. *(Owner to confirm; see 27.11.)* |
| C8 | **Customer due and reward points are counted at creation today.** | A pending, unconfirmed online order shows as a customer due, and points are awarded at sale save. | Online orders: due and points start at **Confirmed**. Cancelling reverses them (the reversal code already exists for delete). |

### 27.11 Decided 29 Nov 17:58 (owner: "do what's best, no collision")
- **C7: a confirmed online order is cancelled.** Sales are reduced **in the period it is cancelled**, the same as returns today, so closed months never change.
- **C8: customer due and reward points for online orders start at Confirmed.** Cancelling reverses them, using the existing reversal code.

### 27.12 No-collision guarantees (how the rules are enforced, not just documented)

**1. Database rules**
- A CHECK constraint stops a sale from being both an online order and delivery-later: `NOT (is_online_order AND is_delivery_later)`.
- A CHECK constraint keeps reserved stock within physical stock on every batch: `reserved_quantity BETWEEN 0 AND quantity`.
- A partial unique index allows only one online branch per shop: `UNIQUE (consumer_id) WHERE is_online`.
- "An online order must be on the Online branch" spans two tables, so a CHECK can't express it. It is enforced in the service and verified by invariant INV-21.

**2. One state machine.** Online order statuses can only change along allowed paths:
- forward: PENDING → CONFIRMED → PROCESSING → READY → OUT_FOR_DELIVERY → DELIVERED;
- cancel: to CANCELLED from any state before DELIVERED;
- return: RETURNED from OUT_FOR_DELIVERY or DELIVERED;
- back-steps only where listed.

Each change does its stock move, report flag, customer due, points and delivery-partner ledger **in one database transaction**, with the order row locked (`FOR UPDATE`, as `order-update.ts` already does). Anything else is refused.

**3. One place moves stock.** Every hold, take-out, release and restock goes through `inventory/utils/stock-mutation.util.ts`, which already uses conditional updates: no direct `quantity` writes anywhere else. A lint or test guard fails CI if new code writes `quantity` or `reserved_quantity` directly.

**4. Guards on the existing screens**
- **Returns** are refused until stock has actually left: delivery-later must be Delivered, an online order must be Out for delivery or later. This also fixes the existing phantom-stock bug, C3.
- **Delete and restore** know every online state.
- **The POS form** hides "Deliver later" when "Online order" is ticked, and switches the branch to Online.

**5. Invariants** (run after every integration test, alongside INV-01…13)
- **INV-17:** every batch has `0 ≤ reserved_quantity ≤ quantity`.
- **INV-18:** reserved stock = the sum of open delivery-later reservations + open online holds (PENDING to READY).
- **INV-20:** no sale is both online and delivery-later.
- **INV-21:** every online order is on its shop's Online branch.
- **INV-22:** every online order counted in sales has `confirmed_at`, and no PENDING or never-confirmed order is counted.

**6. Tests that look for collisions**
- **Characterization tests first.** The current delivery-later and online-order behaviour (stock, partner ledger, payments, points, delete and restore) is pinned with tests **before** `sales.service` changes, so any unintended change turns CI red.
- **Randomised status-sequence tests** using `fast-check`, a property-testing library. They try thousands of random paths for online and delivery-later orders, including concurrent ones on the same batch, and check after every step that:
  - stock never goes negative;
  - INV-17, INV-18, INV-20, INV-21 and INV-22 hold;
  - sales, due and points match the rules;
  - every stock move has an audit row.
- **Business report checks** in Dhaka and New York time zones, with new cases for online orders confirmed in one month and cancelled in the next (C7).

**7. Existing data**
- A pre-migration report lists any sale with both flags, and any open online order. Those are resolved by hand or left on `stock_mode = LEGACY_DEDUCTED` until they close, so the new constraints can be added safely.
- No stock is moved automatically.

**Order of work.** The returns guard (C3) and the both-flags rule (C1) are small and fix things that can go wrong for shops **today**. They are the first commit of Step 1 when coding starts.

---

### Sources consulted
- **SMS and email (§20–§24):**
  - apidoc.mimsms.com (MiMSMS API v2.1);
  - mimsms.com: masking, promotional pricing, terms of service (updated 9 Jul 2026), FAQ, central-platform notice;
  - resend.com/pricing;
  - Gmail bulk-sender guidelines (support.google.com/mail/answer/81126);
  - AWS SES pricing and tenant docs (alternative).
- **Not verified with the providers:** BTRC rules (quoted via MiMSMS), MiMSMS rate limits and transactional rates.
- **PosClient code:**
  - `backend/prisma/schema.prisma`
  - `docs/SYSTEM.md`
  - `deploy/nginx/posbuzz.conf`, `deploy/docker-compose.prod.yml`
  - `consumer/src/menuItems.tsx`, `consumer/src/constants/permissions.ts`, `consumer/src/utils/upload.ts`
  - `backend/src/auth/*`, `backend/src/consumer/sales/*`
- **Cloudflare for SaaS:** plans, getting started, hostname and certificate validation, apex proxying (developers.cloudflare.com, fetched 29 Nov 2026).
- **Cloudflare Universal SSL limits and Origin CA:** developers.cloudflare.com.
- **Next.js:**
  - the multi-tenant guide;
  - `proxy.ts`, which replaces `middleware.ts` in 16.x;
  - `revalidateTag` (two-argument form);
  - self-hosting caching notes (nextjs.org).
- **Meta Conversions API deduplication** (48-hour window, `event_id`). This is from search snippets; the official page didn't load, so re-check it in P4.

- **Payment gateways:**
  - developer.sslcommerz.com/doc/v4;
  - developer.bka.sh (Tokenized Checkout v2, token management, refund, IPN);
  - aamarpay.readme.io;
  - web2.shurjopay.com.bd (API integration);
  - developer.portpos.com (v2).
  For Nagad, EPS and PayStation, only community SDKs were available (`nagad-payment-gateway`, `eps_payment_gateway`, `paystation`).

**Not yet verified:**
- current ACM pricing;
- whether Configuration Rules can set the SSL mode on the Free plan;
- whether any bKash/Nagad platform or sub-merchant programmes exist.
These are covered by the P0 spikes and D7.
