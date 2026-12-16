/** What /consumer/store/* answers (backend/src/store). Money is a plain number of taka here. */
export interface StoreSettings {
  store: {
    id: number;
    status: "DRAFT" | "LIVE" | "SUSPENDED";
    suspended_reason: string | null;
    published_at: string | null;
  };
  online_branch: { id: number; name: string } | null;
  branches: Array<{
    id: number;
    name: string;
    is_main: boolean;
    is_online: boolean;
  }>;
  domains: Array<{ id: number; hostname: string; is_primary: boolean }>;
  delivery: {
    inside_dhaka: number;
    outside_dhaka: number;
    free_over: number | null;
    free_over_scope: "ALL" | "INSIDE_DHAKA";
    few_left_threshold: number;
    hold_expiry_hours: number;
  } | null;
  payment_methods: Array<{
    method: string;
    enabled: boolean;
    instructions: string | null;
  }>;
}

export interface StoreSettingsChange {
  inside_dhaka?: number;
  outside_dhaka?: number;
  free_over?: number | null;
  free_over_scope?: "ALL" | "INSIDE_DHAKA";
  few_left_threshold?: number;
  hold_expiry_hours?: number;
  cod_enabled?: boolean;
  cod_instructions?: string | null;
  online_branch_name?: string;
}

export interface StoreProductRow {
  id: number;
  name: string;
  code: string | null;
  category: { id: number; name: string } | null;
  variant_count: number;
  price_from: number | null;
  price_to: number | null;
  has_web_price: boolean;
  stock: number;
  is_published: boolean;
  slug: string | null;
  image: string | null;
}

export interface StoreProductList {
  items: StoreProductRow[];
  total: number;
  page: number;
  limit: number;
  counts: { published: number; not_published: number };
  product_limit: number | null;
  host: string | null;
}

export interface StoreProductDetail {
  id: number;
  name: string;
  description: string | null;
  category: { id: number; name: string } | null;
  tags: Array<{ id: number; name: string }>;
  is_published: boolean;
  slug: string | null;
  suggested_slug: string;
  web_description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  size_chart_enabled: boolean;
  size_chart: { cols: string[]; rows: string[][] } | null;
  ask_for_size: boolean;
  goes_well_with: Array<{ id: number; name: string }>;
  variants: Array<{
    id: number;
    name: string;
    sku: string | null;
    regular_price: number;
    web_price: number | null;
    stock: number;
  }>;
  images: Array<{
    media_id: number;
    url: string;
    url_template: string;
    alt: string | null;
    variant_id: number | null;
  }>;
  host: string | null;
}

export interface StoreProductSave {
  slug?: string;
  web_description?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  size_chart_enabled?: boolean;
  size_chart?: { cols: string[]; rows: string[][] } | null;
  ask_for_size?: boolean;
  goes_well_with?: number[];
  prices?: Array<{ variant_id: number; web_price: number | null }>;
  images?: Array<{
    media_id: number;
    alt?: string | null;
    variant_id?: number | null;
  }>;
}

export interface StoreCollection {
  id: number;
  name: string;
  slug: string;
  is_visible: boolean;
  position: number;
  cover: { media_id: number; url: string } | null;
  published_count: number;
}
export interface StoreCollections {
  categories: StoreCollection[];
  tags: StoreCollection[];
}
export interface StoreCollectionChange {
  slug?: string;
  is_visible?: boolean;
  position?: number;
  cover_media_id?: number | null;
}

export interface SiteSection {
  id: string;
  type: "hero" | "products" | "categories" | "banner" | "text" | "image_text";
  enabled: boolean;
  settings: {
    title?: string;
    subtitle?: string;
    body?: string;
    media_id?: number | null;
    button_href?: string;
    button_label?: string;
    category?: string;
    tag?: string;
    limit?: number;
  };
}

export interface SiteData {
  schema_version: number;
  site: { name: string; tagline: string; logo_media_id: number | null };
  theme: {
    preset: "classic" | "modern" | "minimal";
    primary_color: string;
    accent_color: string;
    font: "sans" | "serif" | "bangla";
  };
  header: { show_search: boolean; announcement: string };
  menu: Array<{ label: string; href: string }>;
  home: { sections: SiteSection[] };
  about: { title: string; body: string };
  footer: { text: string; links: Array<{ label: string; href: string }> };
  chat: { whatsapp: string; messenger_page: string };
  seo: { title: string; description: string; og_media_id: number | null };
}

export interface SiteDraft {
  data: SiteData;
  revision: string;
  media: Record<string, { url: string; alt: string | null }>;
  status: "DRAFT" | "LIVE" | "SUSPENDED";
  host: string | null;
  published_at: string | null;
  has_unpublished_changes: boolean;
  categories: Array<{ name: string; slug: string }>;
  tags: Array<{ name: string; slug: string }>;
}

export interface SiteVersion {
  id: number;
  is_live: boolean;
  published_at: string | null;
  published_by: string | null;
}

export interface UploadedSiteImage {
  media_id: number;
  url: string;
  url_template: string;
  alt: string | null;
}

/** Online Store → Settings → Order messages (D-111): four switches, all off until the shop turns them on */
export type OrderMessageSwitch =
  "cod_sms" | "cod_email" | "paid_sms" | "paid_email";

export interface OrderMessageSample {
  text: string;
  segments: number;
  encoding: string;
  unit_poisha: number;
  per_message_poisha: number;
}

export interface OrderMessageSettings extends Record<
  OrderMessageSwitch,
  boolean
> {
  sms_available: boolean;
  email_available: boolean;
  samples: { cod_sms: OrderMessageSample; paid_sms: OrderMessageSample };
}

/** A phone number the web checkout refuses (01XXXXXXXXX) */
export interface BlockedPhone {
  id: number;
  phone: string;
  reason: string | null;
  created_at: string;
}

/** Online Store → Payments (PLAN 13.4): what the screen shows; credentials never come back, only hints */
export type PaymentMode = "SANDBOX" | "LIVE";
export interface PaymentField {
  name: string;
  label: string;
  kind: "text" | "secret" | "pem";
  help?: string;
  hint: string | null;
}
export interface PaymentGatewayCard {
  gateway: "sslcommerz" | "bkash" | "aamarpay" | "shurjopay" | "portwallet" | "eps" | "paystation";
  label: string;
  mode: PaymentMode;
  enabled: boolean;
  status: "NOT_SET_UP" | "TESTING" | "ON" | "NEEDS_ATTENTION";
  display_name: string | null;
  instructions: string | null;
  fields: PaymentField[];
  credentials_saved: { SANDBOX: boolean; LIVE: boolean };
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_mode: PaymentMode | null;
  webhook: { setup: string; url: string | null };
}
export interface ManualPaymentMethod {
  method: "MANUAL_BKASH" | "MANUAL_NAGAD";
  enabled: boolean;
  account_number: string | null;
  instructions: string | null;
}
export interface PaymentsOverview {
  encryption_ready: boolean;
  plan: { gateways_allowed: boolean; limit: number | null; on: number };
  gateways: PaymentGatewayCard[];
  manual: ManualPaymentMethod[];
  support_session: { expires_at: string } | null;
  activity: Array<{
    action: string;
    target: string | null;
    at: string;
    by: string;
  }>;
}
/** One question to the gateway about a payment, as staff see it */
export interface PaymentCheckEntry {
  id: string;
  at: string;
  source: "RETURN" | "IPN" | "RECHECK" | "STAFF";
  hint: string | null;
  gateway_status: string;
  result_status: string;
  note: string | null;
  /** The gateway's answer with keys and buyer details removed */
  answer: Record<string, unknown> | null;
}

export interface OrderPaymentSummary {
  /** Set when a claimed payment was never confirmed and the order is still unpaid */
  unconfirmed_message?: string | null;
  sale_id: number;
  order_number: string;
  method: string;
  method_label: string;
  customer_reference: string | null;
  payment_status: string;
  due: number;
  can_verify_manual: boolean;
  /** What the signed-in person may do in this window (the server hides the rest, D-110) */
  access: {
    /** Verify a send-money payment and ask the gateway again (Manage web orders) */
    manage_order: boolean;
    /** Refund, or send a refund again (Refund online payments) */
    refund: boolean;
  };
  attempts: Array<{
    id: string;
    gateway: string;
    mode: PaymentMode;
    amount: number;
    status: string;
    failure_reason: string | null;
    /** The gateway marked this paid payment as not safe */
    risk_flagged?: boolean;
    transaction_id: string | null;
    created_at: string;
    refunds: Array<{
      id: number;
      amount: number;
      status: string;
      message: string | null;
    }>;
    unconfirmed?: boolean;
    checks?: PaymentCheckEntry[];
  }>;
  refund: {
    attempt_id: string;
    gateway: string;
    label: string;
    amount_left: number;
    can_refund: boolean;
    unrecorded: boolean;
  } | null;
}

export type DomainStatus =
  "WAITING_DNS" | "CHECKING" | "LIVE" | "NEEDS_ATTENTION";

export interface DnsRecord {
  purpose: string;
  type: "CNAME" | "TXT";
  name: string;
  value: string;
}

export interface StoreDomain {
  id: number;
  hostname: string;
  kind: "SUBDOMAIN" | "CUSTOM";
  is_primary: boolean;
  status: DomainStatus;
  status_text: string;
  suspended: boolean;
  reason: string | null;
  last_checked_at: string | null;
  went_live_at: string | null;
  instructions: {
    records: DnsRecord[];
    steps: string[];
    note: string | null;
  } | null;
}

export interface StoreDomains {
  cname_target: string;
  available: boolean;
  plan_allows: boolean;
  limit: number;
  can_add: boolean;
  domains: StoreDomain[];
}

export interface StoreSeo {
  allow_search_engines: boolean;
  search_console_token: string | null;
  local_business_markup: boolean;
  store_status: "DRAFT" | "LIVE" | "SUSPENDED";
  site_host: string | null;
  has_preview_link: boolean;
  preview_link_created_at: string | null;
}

export interface StoreSeoChange {
  allow_search_engines?: boolean;
  search_console_token?: string | null;
  local_business_markup?: boolean;
}

export interface StorePreviewLink {
  token: string;
  host: string | null;
  created_at: string;
}

export interface TrackingEvent {
  id: number;
  order_number: string;
  status: "WAITING" | "PENDING" | "SENT" | "SKIPPED" | "FAILED";
  value: string;
  reason: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface StoreTracking {
  meta_enabled: boolean;
  meta_pixel_id: string | null;
  capi_token_set: boolean;
  capi_token_hint: string | null;
  meta_test_event_code: string | null;
  ga4_enabled: boolean;
  ga4_measurement_id: string | null;
  encryption_ready: boolean;
  recent_events: TrackingEvent[];
}

export interface StoreTrackingChange {
  meta_enabled?: boolean;
  meta_pixel_id?: string | null;
  capi_token?: string;
  remove_capi_token?: boolean;
  meta_test_event_code?: string | null;
  ga4_enabled?: boolean;
  ga4_measurement_id?: string | null;
}

export type CampaignGrouping = "campaign" | "source";

export interface CampaignFigures {
  orders: number;
  cancelled_orders: number;
  sales: string;
  cancelled: string;
  returned: string;
  net_sales: string;
  cost: string;
  profit: string;
  units_without_cost: number;
}

export interface CampaignReportRow extends CampaignFigures {
  source: string | null;
  medium: string | null;
  campaign: string | null;
}

export interface CampaignReport {
  from: string;
  to: string;
  group_by: CampaignGrouping;
  rows: CampaignReportRow[];
  totals: CampaignFigures;
}
