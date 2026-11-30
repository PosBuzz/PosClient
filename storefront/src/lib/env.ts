/** Server-only settings, read at request time so one built image serves any environment. */
export interface StorefrontEnv {
  apiUrl: string;
  secret: string;
  /** Staging and other copies: nothing may be indexed (PLAN 11) */
  noindex: boolean;
  /** On unless `STOREFRONT_ORDERS_ENABLED=false` (the backend has `POST /public/store/orders` since D-095) */
  ordersEnabled: boolean;
  /** The header our own reverse proxy overwrites with the visitor's address, for example `x-real-ip`. Unset: none is sent */
  clientIpHeader: string | null;
  production: boolean;
}

const DEV_SECRET = 'dev-store-internal-secret-not-for-production'; // the backend's development default

export function env(source: Record<string, string | undefined> = process.env): StorefrontEnv {
  const production = source.NODE_ENV === 'production';
  const secret = source.STORE_INTERNAL_SECRET || (production ? '' : DEV_SECRET);
  if (!secret) throw new Error('STORE_INTERNAL_SECRET is required');
  return {
    apiUrl: (source.STORE_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, ''),
    secret,
    noindex: source.STOREFRONT_NOINDEX === 'true',
    ordersEnabled: source.STOREFRONT_ORDERS_ENABLED !== 'false',
    clientIpHeader: source.STOREFRONT_CLIENT_IP_HEADER?.trim().toLowerCase() || null,
    production,
  };
}
