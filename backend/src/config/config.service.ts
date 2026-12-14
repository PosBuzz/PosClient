import { Injectable } from '@nestjs/common';
import { ConfigService as NestConfigService } from '@nestjs/config';
import type { GatewaySlug } from '../store/payments/gateway-adapter';

@Injectable()
export class ConfigService {
  constructor(private configService: NestConfigService) {}

  get nodeEnv(): string {
    return this.configService.get<string>('NODE_ENV') || 'development';
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get port(): number {
    return this.configService.get<number>('PORT') || 8000;
  }

  get jwtSecret(): string {
    const secret = this.configService.get<string>('JWT_SECRET_KEY');
    if (!secret) {
      throw new Error('JWT_SECRET_KEY is not defined in environment variables');
    }

    return secret;
  }

  get csrfSecret(): string {
    return this.configService.get<string>('CSRF_SECRET_KEY') || this.jwtSecret;
  }

  get jwtAlgorithm(): string {
    return this.configService.get<string>('JWT_ALGORITHM') || 'HS256';
  }

  get jwtExpiration(): string {
    return this.configService.get<string>('JWT_EXPIRATION') || '15m';
  }

  get jwtRefreshExpiration(): string {
    return this.configService.get<string>('JWT_REFRESH_EXPIRATION') || '7d';
  }

  get databaseUrl(): string {
    const url = this.configService.get<string>('DATABASE_URL');
    if (!url) {
      throw new Error('DATABASE_URL is not defined in environment variables');
    }
    return url;
  }

  // Database configuration
  get dbHost(): string {
    return this.configService.get<string>('DB_HOST') || 'localhost';
  }

  get dbPort(): number {
    return this.configService.get<number>('DB_PORT') || 5432;
  }

  get dbUsername(): string {
    const username = this.configService.get<string>('DB_USERNAME');
    if (!username) {
      throw new Error('DB_USERNAME is not defined in environment variables');
    }
    return username;
  }

  get dbPassword(): string {
    const password = this.configService.get<string>('DB_PASSWORD');
    if (!password) {
      throw new Error('DB_PASS is not defined in environment variables');
    }
    return password;
  }

  get dbName(): string {
    const name = this.configService.get<string>('DB_NAME');
    if (!name) {
      throw new Error('DB_NAME is not defined in environment variables');
    }
    return name;
  }

  /** Redis cache is optional; see REDIS_ENABLED in config.schema.ts */
  get redisEnabled(): boolean {
    return String(this.configService.get('REDIS_ENABLED')) === 'true';
  }

  /** RabbitMQ queue is optional; see RABBITMQ_ENABLED in config.schema.ts */
  get rabbitMQEnabled(): boolean {
    return String(this.configService.get('RABBITMQ_ENABLED')) === 'true';
  }

  // Redis configuration
  get redisHost(): string {
    return this.configService.get<string>('REDIS_HOST') || 'localhost';
  }

  get redisPort(): number {
    return this.configService.get<number>('REDIS_PORT') || 6379;
  }
  get redisPassword(): string | undefined {
    return this.configService.get<string | undefined>('REDIS_PASSWORD');
  }
  get redisPrefix(): string {
    return this.configService.get<string>('REDIS_PREFIX') || 'posbuzz';
  }

  /** Prefix of every BullMQ key, so test and dev stacks sharing one Redis never meet */
  get queuePrefix(): string {
    return `${this.redisPrefix}:bull`;
  }

  /** The worker registers a do-nothing processor on every business queue (local and e2e stacks only) */
  get workerNoopProcessors(): boolean {
    return String(this.configService.get('WORKER_NOOP_PROCESSORS')) === 'true';
  }

  get workerShutdownTimeoutMs(): number {
    return (
      this.configService.get<number>('WORKER_SHUTDOWN_TIMEOUT_MS') || 25000
    );
  }

  get workerHeartbeatFile(): string | undefined {
    return this.configService.get<string>('WORKER_HEARTBEAT_FILE') || undefined;
  }

  get outboxRelayBatchSize(): number {
    return this.configService.get<number>('OUTBOX_RELAY_BATCH_SIZE') || 50;
  }

  get outboxRelayPollMs(): number {
    return this.configService.get<number>('OUTBOX_RELAY_POLL_MS') || 1000;
  }

  get cacheTtl(): number {
    return this.configService.get<number>('CACHE_TTL') || 3600; // Default: 1 hour in seconds
  }

  // CORS settings
  get corsOrigins(): string[] {
    const origins = this.configService.get<string>('CORS_ORIGINS');
    return origins
      ? origins.split(',')
      : [
          'http://localhost:3001',
          'http://localhost:3000',
          'http://localhost:5173',
        ];
  }

  get rabbitMQUrl(): string {
    return (
      this.configService.get<string>('RABBITMQ_URL') || 'amqp://localhost:5672'
    );
  }

  get fastApiUrl(): string {
    // Make sure this doesn't end with a trailing slash
    const url = this.configService.get<string>('FASTAPI_URL');
    if (!url) {
      throw new Error('FASTAPI_URL is not defined in environment variables');
    }

    // Remove trailing slash if present
    return url.endsWith('/') ? url.slice(0, -1) : url;
  }

  // Postgres binaries paths
  get pgDumpPath(): string {
    // In Docker: 'pg_dump' (installed via apk)
    // In local dev: Full path to DBngin binary
    return this.configService.get<string>('PG_DUMP_PATH') || 'pg_dump';
  }

  get psqlPath(): string {
    // In Docker: 'psql' (installed via apk)
    // In local dev: Full path to DBngin binary
    return this.configService.get<string>('PSQL_PATH') || 'psql';
  }

  // Portfolio publish hook. Both values are optional: when either is missing,
  // the marketing site simply refreshes on its own ISR schedule instead.
  get portfolioRevalidateUrl(): string | undefined {
    return this.configService.get<string>('PORTFOLIO_REVALIDATE_URL');
  }

  get portfolioRevalidateSecret(): string | undefined {
    return this.configService.get<string>('PORTFOLIO_REVALIDATE_SECRET');
  }

  // Cloudinary signed uploads. All three are optional: the signature endpoint is unavailable (503) until they are set.
  get cloudinaryCloudName(): string | undefined {
    return this.configService.get<string>('CLOUDINARY_CLOUD_NAME') || undefined;
  }

  get cloudinaryApiKey(): string | undefined {
    return this.configService.get<string>('CLOUDINARY_API_KEY') || undefined;
  }

  get cloudinaryApiSecret(): string | undefined {
    return this.configService.get<string>('CLOUDINARY_API_SECRET') || undefined;
  }

  /** `none` keeps the API running without sending any mail; see EMAIL_PROVIDER in config.schema.ts */
  get emailProvider(): 'none' | 'resend' | 'smtp' | 'capture' {
    return (
      this.configService.get<'none' | 'resend' | 'smtp' | 'capture'>(
        'EMAIL_PROVIDER',
      ) ?? 'none'
    );
  }

  /** True only on the staging server (D-140): capture providers and FIXED_OTP_CODE are allowed, real providers are refused */
  get stagingMode(): boolean {
    return this.configService.get<boolean>('STAGING_MODE') === true;
  }

  /** The one-time code every two-step login code is, on staging only (D-140); undefined everywhere else */
  get fixedOtpCode(): string | undefined {
    return this.stagingMode
      ? this.configService.get<string>('FIXED_OTP_CODE') || undefined
      : undefined;
  }

  get emailFrom(): string {
    return (
      this.configService.get<string>('EMAIL_FROM') ||
      'PosBuzz <store@posbuzz.xyz>'
    );
  }

  get emailReplyTo(): string | undefined {
    return this.configService.get<string>('EMAIL_REPLY_TO') || undefined;
  }

  get resendApiKey(): string | undefined {
    return this.configService.get<string>('RESEND_API_KEY') || undefined;
  }

  get resendWebhookSecret(): string | undefined {
    return this.configService.get<string>('RESEND_WEBHOOK_SECRET') || undefined;
  }

  /** `none` sends no SMS and charges nothing; `mock` is in-memory; `mimsms` is the real adapter. See SMS_PROVIDER in config.schema.ts */
  get smsProvider(): 'none' | 'mock' | 'mimsms' | 'capture' {
    return (
      this.configService.get<'none' | 'mock' | 'mimsms' | 'capture'>(
        'SMS_PROVIDER',
      ) ?? 'none'
    );
  }

  get mimsmsBaseUrl(): string {
    return (
      this.configService.get<string>('MIMSMS_BASE_URL') ||
      'https://api.mimsms.com/api/V2'
    );
  }

  get mimsmsUsername(): string {
    return this.configService.get<string>('MIMSMS_USERNAME') ?? '';
  }

  get mimsmsApiKey(): string {
    return this.configService.get<string>('MIMSMS_API_KEY') ?? '';
  }

  get mimsmsTimeoutMs(): number {
    return Number(this.configService.get<number>('MIMSMS_TIMEOUT_MS') ?? 15000);
  }

  /** Base of the public invoice links, without a trailing slash */
  get invoiceBaseUrl(): string {
    const value =
      this.configService.get<string>('INVOICE_BASE_URL') ||
      'http://localhost:8000';
    return value.replace(/\/+$/, '');
  }

  /** Base of short tracked campaign links, without a trailing slash */
  get shortLinkBaseUrl(): string {
    const value =
      this.configService.get<string>('SHORT_LINK_BASE_URL') ||
      'http://localhost:8000';
    return value.replace(/\/+$/, '');
  }

  /** The domain under which every shop's free store address lives (`<pos subdomain>.<this>`) */
  get storeBaseDomain(): string {
    return (
      this.configService.get<string>('STORE_BASE_DOMAIN') || 'localhost'
    ).toLowerCase();
  }

  /**
   * Where custom domains are connected (PLAN 4.3): `mock` (default outside production), `cloudflare` (needs CF_API_TOKEN and
   * CF_ZONE_ID) or `none` (default in production until Cloudflare for SaaS is set up: adding a domain says it is not available).
   */
  get cloudflareHostnamesProvider(): 'mock' | 'cloudflare' | 'none' {
    const set = (
      this.configService.get<string>('CF_HOSTNAMES_PROVIDER') ?? ''
    ).toLowerCase();
    if (set === 'mock' || set === 'cloudflare' || set === 'none') return set;
    return this.configService.get<string>('NODE_ENV') === 'production'
      ? 'none'
      : 'mock';
  }

  get cloudflareApiToken(): string {
    return this.configService.get<string>('CF_API_TOKEN') ?? '';
  }

  get cloudflareZoneId(): string {
    return this.configService.get<string>('CF_ZONE_ID') ?? '';
  }

  /** What a shop's domain points to: `customers.<STORE_BASE_DOMAIN>` unless `STORE_CNAME_TARGET` says otherwise */
  get storeCnameTarget(): string {
    return (
      this.configService.get<string>('STORE_CNAME_TARGET') ||
      `customers.${this.storeBaseDomain}`
    ).toLowerCase();
  }

  /** Other domains the platform runs on (comma separated); a shop cannot connect them or anything under them */
  get storePlatformDomains(): string[] {
    return (this.configService.get<string>('STORE_PLATFORM_DOMAINS') ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
  }

  /**
   * Where Conversions API events are posted (Online Store Step 10). Unset: the real Graph API in production, nowhere
   * elsewhere (tests and local runs point it at the mock).
   */
  get metaGraphUrl(): string {
    const set = this.configService.get<string>('META_GRAPH_URL');
    if (set !== undefined && set !== '') return set.replace(/\/+$/, '');
    return this.isProduction ? 'https://graph.facebook.com/v24.0' : '';
  }

  /** The storefront's address inside the server network; unset means it is not told to clear its cache */
  get storefrontInternalUrl(): string {
    return (
      this.configService.get<string>('STOREFRONT_INTERNAL_URL') ?? ''
    ).replace(/\/+$/, '');
  }

  /** Shared with the storefront, which signs every call (PLAN 4.4). Empty = every signed check fails. */
  get storeInternalSecret(): string {
    return this.configService.get<string>('STORE_INTERNAL_SECRET') ?? '';
  }

  /** Secret of the Turnstile widget; empty means the human check is off */
  get turnstileSecret(): string {
    return this.configService.get<string>('TURNSTILE_SECRET_KEY') ?? '';
  }

  get turnstileVerifyUrl(): string {
    return (
      this.configService.get<string>('TURNSTILE_VERIFY_URL') ||
      'https://challenges.cloudflare.com/turnstile/v0/siteverify'
    );
  }

  /**
   * Key that seals the shops' gateway credentials (AES-256-GCM; PLAN 9 and 13.5), 32 bytes as base64 or 64 hex characters.
   * One key per environment, kept in the server env and never in git. Unset in production = credentials cannot be saved
   * (the settings answer 503); a fixed development value is used elsewhere so local runs and tests work.
   */
  get paymentEncryptionKey(): string {
    const key = this.configService.get<string>('PAYMENT_ENCRYPTION_KEY');
    if (key) return key;
    return this.isProduction
      ? ''
      : 'ZGV2LXBheW1lbnQta2V5LW5vdC1mb3ItcHJvZC0xMjM=';
  }

  /** Base URL a payment gateway is called on; the sandbox and live addresses can be pointed at a mock for tests and QA */
  gatewayBaseUrl(gateway: GatewaySlug, mode: 'SANDBOX' | 'LIVE'): string {
    const defaults = {
      sslcommerz: {
        SANDBOX: 'https://sandbox.sslcommerz.com',
        LIVE: 'https://securepay.sslcommerz.com',
      },
      bkash: {
        SANDBOX: 'https://tokenized.sandbox.bka.sh/v2',
        LIVE: 'https://tokenized.pay.bka.sh/v2',
      },
      aamarpay: {
        SANDBOX: 'https://sandbox.aamarpay.com',
        LIVE: 'https://secure.aamarpay.com',
      },
      shurjopay: {
        SANDBOX: 'https://sandbox.shurjopayment.com/api',
        LIVE: 'https://engine.shurjopayment.com/api',
      },
      portwallet: {
        SANDBOX: 'https://api-sandbox.portpos.com/payment/v2',
        LIVE: 'https://api.portpos.com/payment/v2',
      },
      eps: {
        SANDBOX: 'https://sandboxpgapi.eps.com.bd',
        LIVE: 'https://pgapi.eps.com.bd',
      },
      paystation: {
        SANDBOX: 'https://sandbox.paystation.com.bd',
        LIVE: 'https://api.paystation.com.bd',
      },
    } as const;
    const name = `${gateway.toUpperCase()}_${mode}_URL`;
    return (
      this.configService.get<string>(name) || defaults[gateway][mode]
    ).replace(/\/+$/, '');
  }

  /** The address of this API as the gateways and customers reach it (IPN URLs); defaults to the invoice base URL */
  get publicApiUrl(): string {
    const value = this.configService.get<string>('PUBLIC_API_URL');
    return value ? value.replace(/\/+$/, '') : this.invoiceBaseUrl;
  }

  get smsDefaultSenderId(): string {
    return this.configService.get<string>('SMS_DEFAULT_SENDER_ID') || 'PosBuzz';
  }

  /** Provider calls per second across all workers; 0 means no limit */
  get smsProviderRatePerSecond(): number {
    return Number(
      this.configService.get<number>('SMS_PROVIDER_RATE_PER_SECOND') ?? 30,
    );
  }

  /** Most campaign emails one shop sends in an hour (D-112) */
  get emailCampaignMaxPerHour(): number {
    return Number(
      this.configService.get<number>('EMAIL_CAMPAIGN_MAX_PER_HOUR') ?? 2000,
    );
  }

  /** Campaign emails one run sends before it hands over to the next shop's run */
  get emailCampaignBatch(): number {
    return Number(this.configService.get<number>('EMAIL_CAMPAIGN_BATCH') ?? 50);
  }

  get smsLogRetentionMonths(): number {
    return Number(
      this.configService.get<number>('SMS_LOG_RETENTION_MONTHS') ?? 13,
    );
  }

  get smtpHost(): string {
    return this.configService.get<string>('SMTP_HOST') || 'localhost';
  }

  get smtpPort(): number {
    return Number(this.configService.get<number>('SMTP_PORT') ?? 1025);
  }

  get smtpSecure(): boolean {
    return this.configService.get<boolean>('SMTP_SECURE') === true;
  }

  get smtpUser(): string | undefined {
    return this.configService.get<string>('SMTP_USER') || undefined;
  }

  get smtpPassword(): string | undefined {
    return this.configService.get<string>('SMTP_PASSWORD') || undefined;
  }
}
