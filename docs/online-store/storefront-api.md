# Storefront API contract (Step 5c)

The single source of truth for what the storefront app (`storefront/`, Step 5e) calls on the backend. Every route sits under
`/api/v1/public/store`. The backend implements exactly this; if the backend changes, this file changes in the same commit.
Background: `docs/online-store/PLAN.md` sections 4, 6, 10 and D-088/D-090 in `docs/SYSTEM.md`.

Status of each route is marked: **[live]** exists today (Step 5c and 5c-2 are built).

## 1. Who may call, and how

Only the storefront server calls this API (never a browser). Every request carries the signed host (D-088):

| Header | Value |
|---|---|
| `X-Store-Host` | the visitor's host, lowercase, no port (for example `demo.posbuzz.xyz` or `shop.example.com`) |
| `X-Store-Timestamp` | unix seconds when the request is made |
| `X-Store-Signature` | hex `HMAC-SHA256(STORE_INTERNAL_SECRET, "<timestamp>.<host>")` |

A signature is valid for 5 minutes. Every failure is `403 {"statusCode":403,"message":"Invalid store signature.","error":"Forbidden"}`.
The shop is always found from the signed host; nothing in a path, query or body can name a shop. An unknown host, a deleted shop, a
shop without a store, a store that is not LIVE (DRAFT, SUSPENDED) answers every catalogue and order route with
`404 "Store not found."` (the storefront shows its own "coming soon" or "closed" page, using `resolve`, which keeps working).

The storefront route handler that calls `quote`, `orders` and `orders/track` send the visitor's IP in `X-Forwarded-For`, so
the per-visitor limit sees the visitor, not the storefront. Send **one address, the one your own proxy saw** (never a header the
browser sent): the backend reads the first entry and, because the call is signed, believes it. Without it every visitor of every
shop shares the storefront's own bucket.

Limits per minute (429 beyond them, with `Retry-After`): `quote` 30 per visitor and 600 per host; `orders` 10 per visitor, 5 per phone and 300 per host; `orders/track` 20 per visitor, 10 per phone and 600 per host; catalogue reads (categories, tags,
products, sitemap, redirects) 3000 per host, counted together; `resolve` and `config` 3000 per host, counted together.

## 2. Conventions

- **Errors** are always `{ "statusCode": number, "message": string, "error": string }`. `message` is plain words for the visitor and
  may be shown as is. Used codes: 400 (bad input), 403 (signature), 404 (not found), 409 (stock changed, duplicate in progress),
  429 (too many requests; `Retry-After` header in seconds), 503.
- **Money** is a JSON **string** with two decimals, in BDT: `"1250.00"`. Never a number. Quantities are integers. Dates are ISO-8601 UTC strings.
- **Images** are resolved on the server. Every picture is
  `Image = { id, alt, width, height, url, url_template }`. `url` is ready to use (1200 px wide, `f_auto,q_auto`). `url_template` has a
  `{w}` placeholder for responsive sizes: `url_template.replace('{w}', '480')`. Helper in the storefront:
  `const img = (i: Image, w: number) => i.url_template.replace('{w}', String(w))`. The Cloudinary public id and cloud name are never needed by the storefront.
- **Pagination** is a keyset cursor. A list answers `{ items, next_cursor }`; `next_cursor` is an opaque string (do not parse it) or `null` at the end.
  Send it back as `?cursor=`. A cursor is only valid with the same `sort` and filters it came from. A bad cursor is 400 "That page link is not valid."
- **Caching hints** (the API sets `Cache-Control`; the storefront should tag its fetches and revalidate on publish):
  catalogue reads `public, max-age=30, stale-while-revalidate=120`; `config`/`resolve` `public, max-age=15`; `quote`, `orders`, `orders/track`
  and every error from a handler `no-store`. Stock changes with every sale, so product pages should not be cached for longer than the hint.
  Every shop uses the same URLs, so answers say `Vary: X-Store-Host`; **any cache must be keyed by the host**. The signature and
  timestamp headers change every second, so a cache keyed on all request headers never hits: key on host + path + query.
- **What is never exposed:** wholesale price, cost price, product codes, barcodes, batch numbers, `consumer_id` (`resolve` alone gives
  `shop_id` for cache tags), user ids, a Cloudinary public id field, internal ids of promotions. Draft or unpublished products, hidden
  categories and hidden tags are 404 or left out.
- **What stock reveals:** `label` and `left` show a count only at or below the few-left threshold. `max_per_order`, and `max_qty` in a
  quote, are the sellable quantity capped at 20 because a cart needs them, so counts below 20 can be learnt from them. Show `label`, not
  `max_per_order`.

## 3. Shared shapes

```ts
type Money = string;                       // "1250.00"
interface Image { id: number; alt: string | null; width: number | null; height: number | null; url: string; url_template: string }

type StockStatus = 'IN_STOCK' | 'FEW_LEFT' | 'OUT_OF_STOCK';
interface StockInfo {
  status: StockStatus;
  label: string;          // "In stock" | "Only 3 left" | "Out of stock"
  left: number | null;    // set only for FEW_LEFT; null otherwise (the real count above the threshold is never shown)
  max_per_order: number;  // how many may be added to a cart now (sellable quantity, capped at 20)
}

interface CategoryRef { slug: string; name: string }
interface TagRef { slug: string; name: string }

interface ProductCard {
  id: number;
  slug: string;
  name: string;
  category: CategoryRef | null;
  price_from: Money;      // lowest price among variants (website price when set)
  price_to: Money;        // highest (equal to price_from when all variants cost the same)
  image: Image | null;    // gallery position 0
  stock: StockInfo;       // across variants: IN_STOCK if any variant is
  has_variants: boolean;
}

interface Variant {
  id: number;
  name: string;           // "M / Black"
  sku: string | null;
  price: Money;           // the shop's website price when it set one, else the regular price
  stock: StockInfo;
  image: Image | null;    // gallery picture linked to this variant, if any
}

interface ProductDetail extends ProductCard {
  description: string;                    // web description, falling back to the product description; plain text with line breaks
  seo: { title: string; description: string };   // already falls back to name / first 160 chars of description
  images: Array<Image & { position: number; variant_id: number | null }>;   // ordered by position
  variants: Variant[];                    // default variant first
  size_chart: { cols: string[]; rows: string[][] } | null;   // null unless enabled
  ask_for_size: boolean;                  // show "Ask for size" (WhatsApp/Messenger) instead of a guide
  tags: TagRef[];
  goes_well_with: ProductCard[];          // the shop's picks first (published, in-stock-or-not), then in-stock products of the same category or a shared tag; max 8
  goes_well_with_source: 'manual' | 'auto'; // 'manual' when the shop picked any; 'auto' when the row was found by category and tag only
  updated_at: string;
}

interface CategoryOut { id: number; slug: string; name: string; cover: Image | null; product_count: number; position: number }
interface TagOut      { id: number; slug: string; name: string; cover: Image | null; product_count: number; position: number }
```

`product_count` counts published products only. Categories and tags with `is_visible = false`, or with no published product, are left out
of the lists (the product page still shows its own tags that are visible).

## 4. Routes

### 4.1 `GET /resolve?host=<host>` [live]
Shop id, primary host, status, currency and, only while LIVE, the published storefront version `{id, published_at, data, media}`. `data` is the
theme/site content validated by `storefront-schema.ts` (see section 6). `host` must equal `X-Store-Host`, else 400.

Since Step 8 (D-097) the answer also has `preview: boolean` and `seo: { indexable: boolean, search_console_token: string | null, local_business: boolean }`.
`tracking` is `{ meta_pixel_id, ga4_measurement_id } | null`: the public ids of the tags the shop switched on, null when none, when the store is not LIVE and in a preview (Step 10, D-098; never a token).
`indexable` is true only for a LIVE, public (not preview) site whose owner lets search engines in. A custom domain answers only while it is **Live** and not
switched off by PosBuzz (otherwise 404); a shop whose plan has no custom domains gets `primary_host` = its free address.
`?preview=<token>` (43 URL-safe characters, made by `POST /consumer/store/preview-link`) answers with the **draft** as `published_version`, also while the store
is DRAFT (never while SUSPENDED), `preview: true`, `indexable: false` and `Cache-Control: no-store`; a wrong or revoked token is simply ignored. The catalogue
routes have no preview: for a store that is not LIVE they stay 404.

### 4.2 `GET /config` [live]
`{ shop_name, logo, status, currency, delivery: { inside_dhaka: number, outside_dhaka: number, free_over: number | null, free_over_scope: 'ALL' | 'INSIDE_DHAKA', few_left_threshold: number }, payment_methods: PaymentMethodInfo[], business: { phone: string | null, address: string | null } | null }` where `PaymentMethodInfo` is `{ method: 'COD', instructions }`, `{ method: 'MANUAL_BKASH' | 'MANUAL_NAGAD', instructions, account_number }` (the shop's own number, public) or `{ method: 'ONLINE', gateway: 'sslcommerz' | 'bkash' | 'aamarpay' | 'shurjopay' | 'portwallet' | 'eps' | 'paystation', label, instructions, test_mode }` (only gateways that are On and inside the plan; `test_mode` is true in Sandbox).
`business` (the company profile's phone and address) is null unless the owner switched on LocalBusiness data (SEO & Google).
(For historical reasons `delivery` amounts are numbers here and only here; in `quote`/`orders` everything is `Money`.)

### 4.3 `GET /categories` [5c]
`CategoryOut[]` ordered by `position`, then name. Not paginated.

### 4.4 `GET /tags` [5c]
`TagOut[]`, same rules.

### 4.5 `GET /products` [5c]
Query: `category=<slug>`, `tag=<slug>`, `q=<text>` (2 to 80 chars; matches name, SKU and tag names, case-insensitive), `sort=newest|price_asc|price_desc`
(default `newest`), `cursor`, `limit` (1 to 48, default 24). Search covers product names, variant SKUs and the names of visible tags;
`%` and `_` are ordinary letters. Unknown query parameters are ignored.
Response `{ items: ProductCard[], next_cursor: string | null }`.
`max_per_order` of a card is that of its best-stocked variant: add to cart by variant, from the product page when `has_variants`.
A different `sort` with an old cursor is a 400; when a filter changes, start again without a cursor.
Sort keys: `newest` = published_at desc then id desc; `price_asc`/`price_desc` = lowest variant price then id. An unknown `category`/`tag` slug is an
empty list with `redirect: null`; use `slug-redirects` for old slugs. Products without sellable stock are included (sorted like the rest) with `OUT_OF_STOCK`.

### 4.6 `GET /products/:slug` [5c]
`ProductDetail`. 404 "Product not found." for an unknown, unpublished or hidden product. If the slug was changed, the 404 carries no body hint: call
`slug-redirects/product/:slug`.

### 4.7 `GET /sitemap-data` [5c]
`{ products: [{ slug, updated_at }], categories: [{ slug, updated_at }], tags: [{ slug, updated_at }] }`, published and visible only, newest first, at most
5000 products (a shop above that gets the newest 5000; the sitemap indexes can be split by the storefront).

### 4.8 `GET /slug-redirects/:entity/:slug` [5c]
`entity` is `product`, `category` or `tag`. 200 `{ to_slug: string }` when the old slug was renamed (the storefront answers a permanent redirect, 308, to the new path; the
chain is already collapsed, so `to_slug` is the current slug); 404 "No redirect." otherwise.

### 4.9 `POST /quote` [5c]
The server re-prices the cart. Prices sent by the browser do not exist in this contract.
```ts
interface QuoteRequest {
  items: Array<{ variant_id: number; qty: number }>;   // 1 to 30 lines, qty 1 to 99; a repeated variant_id is merged
  area?: 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA';             // default INSIDE_DHAKA
  promo_code?: string;                                 // reserved: promo codes are not built yet, a code answers a message in `messages`
  phone?: string;                                      // optional: lets customer-only promotions apply; one that is not a BD mobile is ignored
}
interface QuoteLine {
  variant_id: number; product_slug: string; product_name: string; variant_name: string;
  image: Image | null;
  unit_price: Money; qty: number; line_total: Money;
  available: boolean;                // false = line cannot be ordered as asked
  max_qty: number;                   // what can be ordered now
}
interface QuoteResponse {
  lines: QuoteLine[];
  subtotal: Money;                    // sum of line_total
  discount: Money;                    // "0.00" when none
  discount_label: string | null;      // the promotion's name
  promo_code: string | null;          // the promo code that gave the discount, when the visitor typed one that worked (4.9: `promo_code` in, not applied when an automatic offer saves more)
  delivery: Money;                    // "0.00" when free
  delivery_free: boolean;
  total: Money;
  currency: 'BDT';
  can_order: boolean;                 // false if any line is unavailable or the cart is empty
  messages: Array<{ kind: 'info' | 'warning' | 'error'; text: string; variant_id?: number }>;
}
```
The answer is 200. Only the fields above are accepted: any other field (a price, a total, a discount) is a 400. `line_total` is
`unit_price × qty` plus the product's tax when the shop adds tax on top (as at the counter); then an `info` message says
"Item totals include ৳X tax.", and the storefront should not compute line totals itself. `total` = `subtotal - discount + delivery`.
No promotion is worked out while any line is unavailable.

Messages are plain language, for example "Only 2 left of Classic Tee (M).", "Spend ৳350 more for free delivery.", "Classic Tee (M) is out of stock.",
"Eid offer: 10% off applied.", "Spend ৳500 more to get Eid offer." A line with more than the sellable quantity is returned with `available: false`,
`max_qty` set and an `error` message; the request itself is still 200 so the cart can show it. Unknown, unpublished or foreign variants are 400
"One of the items is no longer available." 429 when over the limit. Not cached.

### 4.10 `POST /orders` [live]
```ts
interface OrderRequest {
  idempotency_key: string;            // 16 to 64 chars [A-Za-z0-9_-]; one per checkout attempt, reuse it on retry
  items: Array<{ variant_id: number; qty: number }>;
  customer: { name: string; phone: string; email?: string };   // phone: Bangladesh mobile, 01XXXXXXXXX, +8801... or 8801... accepted
  address: { line: string; area: 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA'; district?: string; note?: string };
  payment_method: 'COD' | 'MANUAL_BKASH' | 'MANUAL_NAGAD' | 'ONLINE';   // must be one `config` lists
  payment_gateway?: 'sslcommerz' | 'bkash' | 'aamarpay' | 'shurjopay' | 'portwallet' | 'eps' | 'paystation';   // required for ONLINE
  payment_ref?: string;               // the customer's bKash/Nagad transaction ID, 6 to 20 letters and numbers; required for MANUAL_*, one order per ID per shop (409)
  promo_code?: string;
  consent: { terms: true; marketing?: boolean; tracking?: boolean };   // tracking: the visitor accepted the shop's cookies (Pixel, GA4)
  tracking?: { utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_term?: string; utm_content?: string;
               gclid?: string; fbclid?: string; fbc?: string; fbp?: string; event_id?: string; landing_path?: string };
  turnstile_token?: string;           // required only when the shop's deployment has Turnstile switched on
}
interface OrderResponse {
  order_number: string;               // "W-1042"
  status: 'PENDING';
  placed_at: string;
  lines: QuoteLine[]; subtotal: Money; discount: Money; delivery: Money; total: Money; currency: 'BDT';
  payment_method: 'COD' | 'MANUAL_BKASH' | 'MANUAL_NAGAD' | 'ONLINE'; cod_amount: Money;   // cod_amount is 0 unless COD
  payment: { status: 'REDIRECT'; redirect_url: string; message: null } | { status: 'FAILED'; redirect_url: null; message: string } | null;   // ONLINE only
  invoice_url: string | null;         // /invoice/<token> path when the digital invoice exists, else null
  purchase_event_id: string;          // the id of the Purchase event, for the browser Pixel (Step 10)
  replayed: boolean;                  // true when this key had already placed the order
}
```
201 on the first call; **200 with the same body and `replayed: true`** when the same `idempotency_key` is sent again (a double click or a retry). While the
first call is still running a second one gets 409 "Your order is being placed. Please wait a moment." Whole order in one transaction: re-quote on
the server, customer found or created by phone, sale created (web order, PENDING, W- number), stock held, promotion counted, order meta, audit, outbox event
`online_order.placed`. If stock changed since the quote: 409 with the plain message ("Only 1 left of Classic Tee (M). Please update your cart.") and
nothing is created. Fake-order controls: per-IP and per-phone rate limit (429), shop-managed blocked phones and a failed human check answer one
neutral 400 "We could not place this order. Please call the shop." (the visitor is not told which control fired). Not cached.

### 4.11 `GET /orders/track?order=W-1042&phone=01712345678` [live]
Both required. Rate limited per IP and per phone (429). An order that does not exist or whose phone does not match is one 404 "We could not find that order. Check the number and phone."
```ts
interface TrackResponse {
  order_number: string; placed_at: string;
  status: 'PLACED' | 'CONFIRMED' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  status_label: string;               // "We received your order", "Confirmed", "Out for delivery", "Delivered", "Cancelled"
  lines: Array<{ product_name: string; variant_name: string; qty: number; unit_price: Money; line_total: Money; image: Image | null }>;
  subtotal: Money; discount: Money; delivery: Money; total: Money;
  payment_label: string;              // "Cash on delivery: pay ৳1,250 when it arrives" | "Paid"
  address_summary: string;            // area and district only, never the full address or phone
  timeline: Array<{ status: string; label: string; at: string }>;
  can_pay_online: boolean;            // online payment chosen, not paid, not cancelled, and not being checked: the page offers `payments/start` again (D-100)
  payment_checking: boolean;          // a return claimed success less than 10 minutes ago and the gateway has not confirmed it: pay again is on hold (D-102)
}
```
Never returned: customer id, full address, phone, cost, branch, staff names, internal notes.

### 4.12 Invoices [live]
`GET /api/v1/public/invoices/<token>` is outside this contract (Step 4, D-087); it is not signed by host.

### 4.13 The other direction: `POST /api/revalidate` on the storefront [live]
The backend calls the storefront (`STOREFRONT_INTERNAL_URL`, unset = never) after a change to a shop's site, products, settings, SEO or domains: one call per
address of the shop, with the same three signed headers for that host. The storefront forgets what it cached for that host and answers `{ "ok": true }`; a bad or
old signature is 403. Best effort: without it the 15 to 30 second cache lifetimes apply.

### 4.14 Payments [live] (D-096)
The browser may send the header `X-Store-Origin: <scheme>://<host[:port]>` on `POST /orders` and `POST /payments/start`; the API uses it only when its
hostname equals the signed host, to build the address the gateway sends the customer back to: `<origin>/pay/return/<gateway>/<attemptId>`.

`POST /payments/start` `{ order: 'W-1042', phone, gateway: 'sslcommerz' | 'bkash' | 'aamarpay' | 'shurjopay' | 'portwallet' | 'eps' | 'paystation' }` returns `{ status: 'REDIRECT', redirect_url }` (a new attempt for that order;
used to try again). The order must be of this shop and the phone must match, else 404 "We could not find that order. Check the number and phone."
A gateway that is not On is 400 "That payment method is not available. Please choose another."; a cancelled order 400; a paid order 409.

`POST /payments/return` `{ gateway, attempt: 'pa_<24 hex>', params: { [name]: string } }` is called when the customer's browser comes back. `params` is what the
gateway carried (`status`, `tran_id`, `val_id`, `paymentID`, ...) and is a hint only: the server asks the gateway itself and checks the amount and our attempt id.
It returns `{ attempt_id, order_number, total: Money, currency: 'BDT', status: 'PAID' | 'PENDING' | 'FAILED' | 'CANCELLED', message: string | null, can_retry: boolean, pay_again_blocked: boolean }`
and may be called again and again (idempotent). A wrong, foreign or malformed attempt is 404 "We could not find that payment."

The gateway's own notice (IPN) goes to the API's domain, not through the storefront: `POST|GET /api/v1/public/pay/<gateway>/<webhookToken>/ipn`. It is never trusted.
The storefront serves `GET|POST /pay/return/<gateway>/<attempt>` (303 to `/pay/result/<gateway>/<attempt>?...`) and the result page.

## 5. Order and quote rules the storefront can rely on
- Stock: sellable quantity in the shop's Online branch, `quantity - reserved_quantity`, expired batches left out (D-077). A web order holds stock; it is deducted later by staff actions.
- Prices: the variant's website price when the shop set one (D-093), else `regular_price`; wholesale is never used. Delivery: `inside_dhaka` or `outside_dhaka`, free when the subtotal after discount is at or above
  `free_over` and the scope matches the area.
- Promotions: the same engine as the POS (active, dates, usage caps, min purchase, min quantity, branch rule). On the web only promotions marked `auto_apply` apply, best
  discount wins, one per order. A promotion that is member-only or per-customer applies when `phone` belongs to an existing customer.
- Phone numbers are stored as 11-digit `01XXXXXXXXX`; the same customer is found by phone.

## 6. Storefront version data (from `resolve`)
`published_version.data` follows `backend/src/store/storefront-schema.ts` (`schema_version`, `site`, `theme`, `header`, `menu`, `home.sections`, `about`, `footer`,
`chat`, `seo`). Section `type` is one of `hero | products | categories | banner | text | image_text`; each section `{ id, type, enabled, settings }`. Pictures in the
site data are media ids (`logo_media_id`, `og_media_id`, and `media_id` inside section settings); the storefront asks the `media` map returned next to the data:
`resolve` adds `published_version.media: { [media_id]: Image }` for every media id found in the data (keys `media_id` or
`*_media_id`, or arrays under `media_ids` / `*_media_ids`; only the shop's own pictures, so an id may be missing from the map).

## 7. Changes log
- 2026-12-01: gateway fixes (D-100): `orders/track` answers `can_pay_online`; a bKash return that bKash itself cannot confirm closes the attempt as `CANCELLED` or `FAILED` from the browser's `status`, with a plain `message`.
- 2026-12-02: tracking (Step 10, D-098): `resolve.tracking`, `orders` takes `consent.tracking` and `tracking.gclid` and answers `purchase_event_id`, `payments/return` answers `purchase_event_id`. `fbclid`, `fbc`, `fbp` and `gclid` are kept only when `consent.tracking` is true. The storefront sends the visitor's browser in `X-Visitor-User-Agent` on `orders`.
- 2026-12-01: payments (Step 6, D-096): `config.payment_methods` lists manual and online methods, `orders` takes `payment_method`, `payment_gateway`, `payment_ref` and answers `payment`; new `payments/start` and `payments/return` (4.14).
- 2026-12-01: custom domains and SEO (Step 8, D-097): `resolve` gained `preview` and `seo` and takes `?preview=`; `config` gained `business`; the backend calls
  the storefront's `POST /api/revalidate`.
- 2026-12-01: product publishing exists (D-093). A variant may have a website price; `price_from`, `price_to`, `Variant.price`, sort by price and `quote` use it instead of the regular price. No route or field changed.
- 2026-11-30: first version (Step 5c).
- 2026-11-30: as built (D-090): `resolve` media map, limits, `Vary: X-Store-Host`, what stock reveals, tax in `line_total`, unknown quote
  fields refused. `orders` and `orders/track` (5c-2) are not built.
- 2026-12-01: the storefront app (Step 5e, D-092) is built on this contract. `contracts/storefront/responses.json` records the
  real answers and both sides test against it (`UPDATE_CONTRACTS=1` rewrites it). No route changed.
- 2026-12-01: web orders and tracking are built (Step 5c-2, D-095). As built: the order number is `W-<n>` per shop from `W-1001`; a repeated `idempotency_key`
  of another phone is the neutral 400 (a key is the visitor's own); a replay's `lines` carry the pictures and no `messages`; `promo_code` is a 400 "That promo code is
  not valid." (promo codes are not built); `invoice_url` is `null` (the invoice is made when staff confirm the order and goes by SMS or email); the timeline holds the
  steps the data proves (received, first confirmed, delivered; out for delivery and cancelled carry the time of the last change); Processing and Ready read
  "Confirmed", Returned reads "Cancelled"; `tracking` is accepted and stored (UTM, Meta ids, landing path) but nothing reads it yet; `turnstile_token` is checked
  only when the backend has `TURNSTILE_SECRET_KEY` (the storefront shows no widget yet, so leave it unset). `contracts/storefront/responses.json` records
  `order`, `orderReplay`, `orderRefused`, `orderStock`, `track` and `trackMissing`.
- 2026-12-02: payment rechecks (D-102): `orders/track` answers `payment_checking`; `payments/return` answers `pay_again_blocked`, and `payments/start` is a 409 while an earlier payment of the order that the customer's return claimed is being confirmed (first 10 minutes). The storefront's own `POST /api/pay/state {order, phone}` answers `{ checking }` from tracking, for the pages that offer to pay again.
