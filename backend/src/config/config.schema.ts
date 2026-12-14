import * as Joi from 'joi';

export const configValidationSchema = Joi.object({
  // Node environment
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),

  // Server
  PORT: Joi.number().default(80),

  // IANA zone whose calendar days reports and sale numbers use (applied in src/timezone.ts)
  BUSINESS_TIMEZONE: Joi.string().default('Asia/Dhaka'),

  // JWT
  JWT_SECRET_KEY: Joi.string().required(),
  JWT_ALGORITHM: Joi.string()
    .valid('HS256', 'HS384', 'HS512', 'RS256', 'RS384', 'RS512')
    .default('HS256'),
  JWT_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CSRF_SECRET_KEY: Joi.string().optional(),

  // Database connection
  DATABASE_URL: Joi.string().required(),

  // Individual database config
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.optional(),
  DB_NAME: Joi.string().required(),
  // Optional infrastructure, off by default. docker-compose.with-ai.yml turns RabbitMQ on. Redis runs only in the
  // local test and e2e compose files (Step 1d); it is not deployed (PLAN section 27.3, step 11). With REDIS_ENABLED=true
  // the API can add queue jobs and the separate worker process (src/worker.ts) can run; false keeps both inert.
  REDIS_ENABLED: Joi.boolean().default(false),
  RABBITMQ_ENABLED: Joi.boolean().default(false),

  // Individual redis config
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_PASSWORD: Joi.string().allow(''),
  REDIS_PREFIX: Joi.string().default('posbuzz'),

  // Worker process (src/worker.ts). It never starts HTTP and refuses to run while REDIS_ENABLED is false.
  // Registers a do-nothing processor on every business queue so local and e2e stacks can watch jobs being consumed.
  WORKER_NOOP_PROCESSORS: Joi.boolean().default(false),
  // How long a stopping worker waits for running jobs before giving up (ms)
  WORKER_SHUTDOWN_TIMEOUT_MS: Joi.number().integer().min(1000).default(25000),
  // A file the worker touches every 10 s so a container health check can tell it is alive (optional)
  WORKER_HEARTBEAT_FILE: Joi.string().optional(),
  // Outbox relay: rows claimed per batch and the pause when there is nothing to publish (ms)
  OUTBOX_RELAY_BATCH_SIZE: Joi.number().integer().min(1).max(500).default(50),
  OUTBOX_RELAY_POLL_MS: Joi.number().integer().min(50).default(1000),

  // Cache TTL
  CACHE_TTL: Joi.number().default(3600), // Default: 1 hour in seconds

  // CORS
  CORS_ORIGINS: Joi.string().default(
    'http://localhost:3001,http://localhost:3000,http://localhost:5173',
  ),

  // RabbitMQ
  RABBITMQ_URL: Joi.string().default('amqp://localhost:5672'),

  // FastAPI Service
  FASTAPI_URL: Joi.string().required(),

  // Portfolio publish hook (optional; falls back to the site's ISR schedule)
  PORTFOLIO_REVALIDATE_URL: Joi.string().optional(),
  PORTFOLIO_REVALIDATE_SECRET: Joi.string().optional(),

  // Cloudinary signed uploads (optional: without all three, the signature endpoint answers 503 and shops cannot upload images).
  // The API secret never leaves the server; the browser only receives a short-lived signature.
  CLOUDINARY_CLOUD_NAME: Joi.string().optional(),
  CLOUDINARY_API_KEY: Joi.string().optional(),
  CLOUDINARY_API_SECRET: Joi.string().optional(),

  // Staging switch (D-140). True only on the staging server. It turns on the capture providers and FIXED_OTP_CODE, and it
  // REFUSES to start with a real mail or SMS provider (EMAIL_PROVIDER resend or smtp, SMS_PROVIDER mimsms), so staging can never
  // send a real message. Production never sets it; with it unset, `capture` and FIXED_OTP_CODE are refused instead.
  STAGING_MODE: Joi.boolean().default(false),
  // Staging only: every two-step login code is this value (4 to 8 digits) instead of a random one. Refused unless STAGING_MODE=true.
  FIXED_OTP_CODE: Joi.when('STAGING_MODE', {
    is: true,
    then: Joi.string()
      .pattern(/^\d{4,8}$/)
      .allow('')
      .optional(),
    otherwise: Joi.string().valid('').optional(),
  }),

  // Email (docs/online-store/PLAN.md section 21.1). EMAIL_PROVIDER=none (the default) keeps the API booting with no
  // mail at all: nothing is sent, and two-step login cannot be enforced. `resend` is the production adapter (needs
  // RESEND_API_KEY). `smtp` is for a local mail catcher such as Mailpit (SMTP_HOST/SMTP_PORT).
  // `capture` (staging only, D-140) sends nothing and stores each mail in `captured_messages` for the super-admin "Message
  // preview" page. It needs STAGING_MODE=true, and STAGING_MODE=true refuses the real adapters, so a staging server can never
  // send real mail and production can never capture it.
  EMAIL_PROVIDER: Joi.string()
    .valid('none', 'resend', 'smtp', 'capture')
    .when('STAGING_MODE', {
      is: true,
      then: Joi.invalid('resend', 'smtp'),
      otherwise: Joi.invalid('capture'),
    })
    .default('none'),
  EMAIL_FROM: Joi.string().default('PosBuzz <store@posbuzz.com>'),
  EMAIL_REPLY_TO: Joi.string().allow('').optional(),
  RESEND_API_KEY: Joi.string().when('EMAIL_PROVIDER', {
    is: 'resend',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  // Signing secret of the Resend webhook (starts with whsec_). Without it the webhook route answers 503.
  RESEND_WEBHOOK_SECRET: Joi.string().allow('').optional(),
  SMTP_HOST: Joi.string().default('localhost'),
  SMTP_PORT: Joi.number().default(1025),
  SMTP_SECURE: Joi.boolean().default(false),
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASSWORD: Joi.string().allow('').optional(),

  // SMS (docs/online-store/PLAN.md section 22). `mock` (the default outside production) keeps messages in memory and never
  // touches the network; `none` (the default in production) sends nothing and shops are not charged; `mimsms` is the
  // real reseller account (needs MIMSMS_USERNAME and MIMSMS_API_KEY, and this server's IP whitelisted at MiMSMS).
  // `mock` is refused in production so credit is never taken for a message that goes nowhere.
  // `capture` (staging only, D-140) is like `mock` for the shop (the message is charged and delivered as it would be) but
  // keeps the text in `captured_messages` for the "Message preview" page, so it survives a restart. Needs STAGING_MODE=true.
  SMS_PROVIDER: Joi.string()
    .valid('none', 'mock', 'mimsms', 'capture')
    .when('NODE_ENV', { is: 'production', then: Joi.invalid('mock') })
    .when('STAGING_MODE', {
      is: true,
      then: Joi.invalid('mimsms'),
      otherwise: Joi.invalid('capture'),
    })
    .default(process.env.NODE_ENV === 'production' ? 'none' : 'mock'),
  MIMSMS_BASE_URL: Joi.string().default('https://api.mimsms.com/api/V2'),
  MIMSMS_USERNAME: Joi.string().when('SMS_PROVIDER', {
    is: 'mimsms',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  MIMSMS_API_KEY: Joi.string().when('SMS_PROVIDER', {
    is: 'mimsms',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  MIMSMS_TIMEOUT_MS: Joi.number().integer().min(1000).default(15000),
  // Used only with SMS_PROVIDER=mock when no sender ID has been created yet (development); with a real provider a shop sends
  // only from the sender IDs super-admin created and assigned (PLAN 22.3)
  SMS_DEFAULT_SENDER_ID: Joi.string().default('PosBuzz'),
  // Where the public invoice page lives (PLAN 24, Step 4): invoice links are `<INVOICE_BASE_URL>/i/<token>`. No trailing slash.
  // Today the API serves the page itself; when the storefront (Step 5) takes `/i/<token>` over, or a short domain is bought
  // (PLAN Q12), only this value changes.
  INVOICE_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:8000'),
  // Where short tracked links live (PLAN 23.4, Step 7): campaign links are `<SHORT_LINK_BASE_URL>/c/<token>`. No trailing slash.
  // The API serves them itself today; a short domain (PLAN Q12) changes only this value.
  SHORT_LINK_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:8000'),
  // Email campaigns (D-112): one shop may send at most this many campaign emails an hour, and a run hands over after each batch so
  // a big shop never holds up the others. Transactional mail (codes, invoices, order messages) is not counted or delayed.
  EMAIL_CAMPAIGN_MAX_PER_HOUR: Joi.number()
    .integer()
    .min(1)
    .max(100000)
    .default(2000),
  EMAIL_CAMPAIGN_BATCH: Joi.number().integer().min(1).max(500).default(50),
  // Calls per second to the SMS provider across every worker (MiMSMS's real limit is undocumented: set it from what they
  // tell us). 0 turns the limiter off.
  SMS_PROVIDER_RATE_PER_SECOND: Joi.number()
    .integer()
    .min(0)
    .max(1000)
    .default(30),
  // How long message rows (and their text) are kept before the nightly job deletes them (PLAN 20.3 suggests 13)
  SMS_LOG_RETENTION_MONTHS: Joi.number().integer().min(1).max(120).default(13),

  // Online Store (docs/online-store/PLAN.md section 4, Step 5a). Shops' free addresses are `<pos subdomain>.<STORE_BASE_DOMAIN>`
  // (`localhost` for development; the owner's short domain later). STORE_INTERNAL_SECRET is shared with the storefront, which
  // signs every call with it; without it (production default) every public store route answers 403, so nothing is exposed by
  // accident. At least 32 characters when set; outside production a development value is used when it is unset.
  STORE_BASE_DOMAIN: Joi.string().lowercase().hostname().default('localhost'),
  STORE_INTERNAL_SECRET: Joi.string()
    .min(32)
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.optional(),
      otherwise: Joi.string().default(
        'dev-store-internal-secret-not-for-production',
      ),
    }),

  // Cloudflare Turnstile human check on web checkout (PLAN 9). Unset = the check is off and orders need no token. Set it only
  // once the storefront shows the widget (D-095). TURNSTILE_VERIFY_URL exists so tests can point at a mock.
  TURNSTILE_SECRET_KEY: Joi.string().min(8).optional(),
  TURNSTILE_VERIFY_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('https://challenges.cloudflare.com/turnstile/v0/siteverify'),

  // The storefront's internal address (for example http://storefront:3000); unset = no cache clearing, the short TTLs apply
  STOREFRONT_INTERNAL_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),

  // Meta's Graph API for the Conversions API (Online Store Step 10). Defaults to the real one in production only; elsewhere
  // unset means nothing is sent, so a development or test run never reaches Meta. Point it at the mock for QA.
  META_GRAPH_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),

  // Custom domains (docs/online-store/PLAN.md 4.3, Step 8). `mock` is the default outside production; production stays `none`
  // until Cloudflare for SaaS is set up (CF_API_TOKEN needs "Custom Hostnames: edit" on CF_ZONE_ID only).
  CF_HOSTNAMES_PROVIDER: Joi.string()
    .valid('mock', 'cloudflare', 'none')
    .optional(),
  CF_API_TOKEN: Joi.string().optional(),
  CF_ZONE_ID: Joi.string().optional(),
  STORE_CNAME_TARGET: Joi.string().lowercase().hostname().optional(),
  STORE_PLATFORM_DOMAINS: Joi.string().optional(),

  // PostgreSQL binaries paths (optional)
  PG_DUMP_PATH: Joi.string(),
  PSQL_PATH: Joi.string(),
});
