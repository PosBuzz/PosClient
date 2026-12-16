// Every route reachable without authentication. Adding to this list requires a reason.
export const PUBLIC_ROUTES: Record<string, string> = {
  'GET /api/v1': 'root hello',
  'GET /api/v1/health': 'load balancer health check',
  'GET /api/v1/metrics':
    'TODO-QUESTION: exposes DB pool metrics without authentication; confirm whether it should be network-restricted',
  'GET /api/v1/auth/csrf-token': 'bootstrap CSRF',
  'POST /api/v1/auth/login-user': 'login (throttled per IP + email)',
  'POST /api/v1/auth/login-superadmin': 'login (throttled per IP + email)',
  'POST /api/v1/auth/2fa/verify':
    'second login step (the emailed code proves the person; throttled per IP + challenge; every failure is one 401)',
  'POST /api/v1/auth/2fa/resend':
    'resend the login code (60 s cooldown, 5 codes per hour, throttled per IP + challenge)',
  'POST /api/v1/webhooks/resend':
    'Resend delivery webhook (no cookies; protected by the Svix signature over the raw body)',
  'POST /api/v1/auth/client-refresh-token':
    'refresh (validated by the refresh cookie)',
  'POST /api/v1/auth/admin-refresh-token':
    'refresh (validated by the refresh cookie)',
  'POST /api/v1/auth/client-logout':
    'logout (invalidates the supplied refresh cookie)',
  'POST /api/v1/auth/admin-logout':
    'logout (invalidates the supplied refresh cookie)',
  'GET /api/v1/public/subdomain/validate':
    'login page checks the tenant subdomain exists',
  'GET /api/v1/public/portfolio/content': 'marketing site content',
  'GET /api/v1/public/portfolio/demo-products': 'marketing site content',
  'GET /api/v1/public/portfolio/faqs': 'marketing site content',
  'GET /api/v1/public/portfolio/features': 'marketing site content',
  'GET /api/v1/public/portfolio/pricing-plans': 'marketing site content',
  'GET /api/v1/public/portfolio/settings': 'marketing site content',
  'GET /api/v1/public/portfolio/solutions': 'marketing site content',
  'GET /api/v1/public/portfolio/testimonials': 'marketing site content',
  'GET /i/:token':
    'public invoice page (PLAN 24): the unguessable 24-character token is the key, noindex, rate limited per IP (ThrottlerGuard), every refusal is the same 404',
  'GET /i/:token/pdf':
    'the same invoice as a PDF (same token rules, 20 requests a minute per IP)',
  'GET /api/v1/public/invoices/:token':
    'the same invoice as JSON for the storefront (same token rules, 60 requests a minute per IP)',
  'GET /c/:token':
    'short campaign link (PLAN 23.4): the 10-character token is the key; an offer link counts the click and redirects, an unsubscribe link only shows a page; noindex, rate limited per IP (ThrottlerGuard)',
  'POST /api/v1/public/c/:token/unsubscribe':
    'the button on the unsubscribe page: the unguessable token is the key, opts the number out of that shop only (20 a minute per IP)',
  'POST /api/v1/public/portfolio/leads':
    'marketing site contact form (ThrottlerGuard)',
  'POST /api/v1/public/store/payments/start':
    'storefront server only: signed host; starts or retries the gateway payment of an order named by number and its phone (D-096)',
  'POST /api/v1/public/store/payments/return':
    'storefront server only: signed host; the return from a gateway is a hint, the server asks the gateway and checks amount and order (D-096)',
  'POST /api/v1/public/pay/:gateway/:token/ipn':
    'gateway IPN: the unguessable per-shop webhook token names the shop; nothing in the body is believed, the gateway is asked (rate limited, D-096)',
  'GET /api/v1/public/pay/:gateway/:token/ipn':
    'gateway IPN by GET (same rules as the POST)',
  'GET /api/v1/public/store-host/known':
    'The web server asks whether a name is a Live custom shop address before it serves it (nginx cannot sign); 204 or 404 with an empty body, reveals only what opening the site shows',
  'GET /api/v1/public/store/config':
    'storefront server only: the HMAC-signed host headers are the credential (StoreSignatureGuard, D-088)',
  'GET /api/v1/public/store/resolve':
    'storefront server only: the HMAC-signed host headers are the credential (StoreSignatureGuard, D-088)',
  'GET /api/v1/public/store/categories':
    'web catalogue: signed host, published products only, rate limited per shop (D-090)',
  'GET /api/v1/public/store/products':
    'web catalogue: signed host, published products only, rate limited per shop (D-090)',
  'GET /api/v1/public/store/products/:slug':
    'web catalogue: signed host, published products only, rate limited per shop (D-090)',
  'GET /api/v1/public/store/sitemap-data':
    'web catalogue: signed host, published products only, rate limited per shop (D-090)',
  'GET /api/v1/public/store/slug-redirects/:entity/:slug':
    'web catalogue: signed host, published products only, rate limited per shop (D-090)',
  'GET /api/v1/public/store/tags':
    'web catalogue: signed host, published products only, rate limited per shop (D-090)',
  'POST /api/v1/public/store/quote':
    'web cart pricing: signed host, server prices only, rate limited per visitor and per shop (D-090)',
  'POST /api/v1/public/store/orders':
    'web checkout: signed host, server prices only, idempotency key, rate limited per visitor, phone and shop, blocked phones and optional Turnstile (D-095)',
  'GET /api/v1/public/store/orders/track':
    'order tracking: signed host, order number plus its own phone, one 404 for every miss, rate limited per visitor, phone and shop (D-095)',
};

// Client/admin-guarded routes that intentionally need no specific permission.
export const AUTH_ONLY_ROUTES: Record<string, string> = {
  'GET /api/v1/auth/2fa/client/status':
    'the signed-in person reads their own two-step status',
  'POST /api/v1/auth/2fa/client/email/send-code':
    'own email confirmation code (the account is the session)',
  'POST /api/v1/auth/2fa/client/email/confirm':
    'confirms the own email with the emailed code',
  'POST /api/v1/auth/2fa/client/settings/send-code':
    'own code for changing the two-step switch',
  'PATCH /api/v1/auth/2fa/client/settings':
    'own two-step switch; needs the password and a fresh emailed code',
  'GET /api/v1/auth/2fa/admin/status':
    'the signed-in person reads their own two-step status',
  'POST /api/v1/auth/2fa/admin/email/send-code':
    'own email confirmation code (the account is the session)',
  'POST /api/v1/auth/2fa/admin/email/confirm':
    'confirms the own email with the emailed code',
  'POST /api/v1/auth/2fa/admin/settings/send-code':
    'own code for changing the two-step switch',
  'PATCH /api/v1/auth/2fa/admin/settings':
    'own two-step switch; needs the password and a fresh emailed code',
  'GET /api/v1/auth/client': 'current user',
  'GET /api/v1/auth/admin': 'current admin',
  'GET /api/v1/consumer/features':
    "the signed-in shop's own plan features, read by every user so the app can hide menus; the server checks the feature and permission again on each protected route",
  'POST /api/v1/consumer/uploads/signature':
    'permission checked in the handler per purpose (shop logo: companyProfile; brand and product pictures: add_product or edit_product); the folder always follows the login',
  'GET /api/v1/admin/consumers/check-subdomain':
    'availability check used while creating a consumer; reveals only taken/free',
  'POST /api/v1/ai/auto-description':
    'TODO-QUESTION: any signed-in user can call the AI gateway; confirm whether add_product/edit_product should be required',
  'POST /api/v1/ai/description-feedback':
    'TODO-QUESTION: same as auto-description',
  'POST /api/v1/consumer/import/:entity':
    'permission checked in the handler per entity (products: add_product, inventory: inventory_batches, customers: customers)',
  'GET /api/v1/consumer/import/:entity/columns':
    'permission checked in the handler per entity',
  'POST /api/v1/consumer/import/:entity/preview':
    'permission checked in the handler per entity',
  'GET /api/v1/consumer/import/:entity/template':
    'permission checked in the handler per entity',
};

// Routes that violate a rule today, with the KI that tracks them. BE-ROUTE-016 keeps this honest.
export const KNOWN_VIOLATIONS: Record<string, string> = {};
