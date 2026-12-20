/**
 * The shapes of the public store API, copied from docs/online-store/storefront-api.md (sections 3 and 4). That file is the
 * source of truth; `contracts/storefront/*.json` records what the backend really answers and both sides test against it.
 */
export type Money = string; // "1250.00"

export interface Image {
  id: number;
  alt: string | null;
  width: number | null;
  height: number | null;
  url: string;
  url_template: string;
}

export type StockStatus = 'IN_STOCK' | 'FEW_LEFT' | 'OUT_OF_STOCK';
export interface StockInfo {
  status: StockStatus;
  label: string;
  left: number | null;
  max_per_order: number;
}

export interface CategoryRef { slug: string; name: string }
export type TagRef = CategoryRef;

export interface ProductCard {
  id: number;
  slug: string;
  name: string;
  category: CategoryRef | null;
  price_from: Money;
  price_to: Money;
  image: Image | null;
  stock: StockInfo;
  has_variants: boolean;
}

export interface Variant {
  id: number;
  name: string;
  sku: string | null;
  price: Money;
  stock: StockInfo;
  image: Image | null;
  /** How much one step of the quantity box adds: 1, or 0.5 for something sold by weight or volume (1.5 kg) */
  qty_step?: number;
}

export interface ProductDetail extends ProductCard {
  description: string;
  seo: { title: string; description: string };
  images: Array<Image & { position: number; variant_id: number | null }>;
  variants: Variant[];
  size_chart: { cols: string[]; rows: string[][] } | null;
  ask_for_size: boolean;
  tags: TagRef[];
  goes_well_with: ProductCard[];
  /** 'manual' when the owner picked the products, 'auto' when they were found by category and tag */
  goes_well_with_source?: 'manual' | 'auto';
  updated_at: string;
}

export interface Collection {
  id: number;
  slug: string;
  name: string;
  cover: Image | null;
  product_count: number;
  position: number;
}

export interface ProductPage { items: ProductCard[]; next_cursor: string | null }

export interface SitemapData {
  products: Array<{ slug: string; updated_at: string }>;
  categories: Array<{ slug: string; updated_at: string }>;
  tags: Array<{ slug: string; updated_at: string }>;
}

export type StoreStatus = 'DRAFT' | 'LIVE' | 'SUSPENDED';

export interface Resolved {
  shop_id: number;
  host: string;
  primary_host: string;
  is_primary_host: boolean;
  status: StoreStatus;
  currency: string;
  /** The answer shows the draft, for someone holding the shop's preview link */
  preview: boolean;
  /** The public ids of the tags the shop switched on; null when none, and always null in a preview */
  tracking: { meta_pixel_id: string | null; ga4_measurement_id: string | null } | null;
  seo: {
    /** Live, public, not a preview, and the owner lets search engines in */
    indexable: boolean;
    /** The `content` of Google Search Console's verification tag */
    search_console_token: string | null;
    /** The owner agreed to tell search engines the shop's address and phone */
    local_business: boolean;
  };
  published_version: {
    id: number;
    published_at: string | null;
    data: unknown;
    media: Record<string, Image>;
  } | null;
}

export interface StoreConfig {
  shop_name: string;
  logo: string | null;
  /** Only when the owner asked for LocalBusiness data */
  business: { phone: string | null; address: string | null } | null;
  status: StoreStatus;
  currency: string;
  delivery: {
    inside_dhaka: number;
    outside_dhaka: number;
    free_over: number | null;
    free_over_scope: 'ALL' | 'INSIDE_DHAKA';
    few_left_threshold: number;
  } | null;
  payment_methods: PaymentMethodInfo[];
}

/** How the shop takes payment (storefront-api.md 4.2): cash on delivery, "send money" to the shop's own number, or an online gateway */
export type PaymentMethodInfo =
  | { method: 'COD'; instructions: string | null }
  | { method: 'MANUAL_BKASH' | 'MANUAL_NAGAD'; instructions: string | null; account_number: string | null }
  | { method: 'ONLINE'; gateway: PaymentGateway; label: string; instructions: string | null; test_mode: boolean };

export const PAYMENT_GATEWAYS = ['sslcommerz', 'bkash', 'aamarpay', 'shurjopay', 'portwallet', 'eps', 'paystation'] as const;
export type PaymentGateway = (typeof PAYMENT_GATEWAYS)[number];
export type PaymentMethod = 'COD' | 'MANUAL_BKASH' | 'MANUAL_NAGAD' | 'ONLINE';

export type DeliveryArea = 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA';

export interface QuoteRequest {
  items: Array<{ variant_id: number; qty: number }>;
  area?: DeliveryArea;
  promo_code?: string;
  phone?: string;
}

export interface QuoteLine {
  variant_id: number;
  product_slug: string;
  product_name: string;
  variant_name: string;
  image: Image | null;
  unit_price: Money;
  qty: number;
  line_total: Money;
  available: boolean;
  max_qty: number;
  qty_step?: number;
}

export interface QuoteMessage {
  kind: 'info' | 'warning' | 'error';
  text: string;
  variant_id?: number;
}

export interface QuoteResponse {
  lines: QuoteLine[];
  subtotal: Money;
  discount: Money;
  discount_label: string | null;
  /** The promo code that gave the discount, when the visitor typed one that worked */
  promo_code: string | null;
  delivery: Money;
  delivery_free: boolean;
  total: Money;
  currency: 'BDT';
  can_order: boolean;
  messages: QuoteMessage[];
}

/** `POST /orders` (4.10) */
export const TRACKING_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'fbc', 'fbp', 'landing_path'] as const;

export interface OrderRequest {
  idempotency_key: string;
  items: Array<{ variant_id: number; qty: number }>;
  customer: { name: string; phone: string; email?: string };
  address: { line: string; area: DeliveryArea; district?: string; note?: string };
  payment_method: PaymentMethod;
  /** Which gateway, for ONLINE */
  payment_gateway?: PaymentGateway;
  /** The transaction ID the customer got when sending money, for MANUAL_BKASH and MANUAL_NAGAD */
  payment_ref?: string;
  promo_code?: string;
  consent: { terms: true; marketing?: boolean; tracking?: boolean };
  /** Campaign labels, and with consent the ad platforms' ids */
  tracking?: Partial<Record<(typeof TRACKING_FIELDS)[number], string>>;
}

export interface OrderResponse {
  order_number: string;
  status: 'PENDING';
  placed_at: string;
  lines: QuoteLine[];
  subtotal: Money;
  discount: Money;
  delivery: Money;
  total: Money;
  currency: 'BDT';
  payment_method: PaymentMethod;
  cod_amount: Money;
  /** For ONLINE: where to send the customer to pay, or why that did not start; null for the other methods */
  payment: { status: 'REDIRECT'; redirect_url: string; message: null } | { status: 'FAILED'; redirect_url: null; message: string } | null;
  invoice_url: string | null;
  /** The id the browser's Purchase event uses, the same as the server's */
  purchase_event_id: string;
  replayed: boolean;
}

/** `GET /orders/track` (4.11): what the customer may see of a web order */
export interface TrackResponse {
  order_number: string;
  placed_at: string;
  status: 'PLACED' | 'CONFIRMED' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  status_label: string;
  lines: Array<{ product_name: string; variant_name: string; qty: number; unit_price: Money; line_total: Money; image: Image | null }>;
  subtotal: Money;
  discount: Money;
  delivery: Money;
  total: Money;
  payment_label: string;
  address_summary: string;
  timeline: Array<{ status: string; label: string; at: string }>;
  /** An online-payment order that is not paid: the page offers to pay again */
  can_pay_online: boolean;
  /** Paying again is on hold while a payment the gateway's page reported is being confirmed */
  payment_checking: boolean;
}

/** `POST /payments/return` (4.12): where a payment stands after the customer came back from the gateway */
export interface PaymentResult {
  attempt_id: string;
  order_number: string;
  purchase_event_id: string;
  total: Money;
  currency: 'BDT';
  status: 'PAID' | 'PENDING' | 'FAILED' | 'CANCELLED';
  message: string | null;
  can_retry: boolean;
  /** Do not offer to pay again: a payment of this order is still being confirmed */
  pay_again_blocked: boolean;
}

/** `POST /payments/start` (4.12) */
export interface PaymentStartRequest {
  order: string;
  phone: string;
  gateway: PaymentGateway;
}

export interface PaymentReturnRequest {
  gateway: PaymentGateway;
  attempt: string;
  params: Record<string, string>;
}
