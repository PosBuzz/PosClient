export interface Customer {
  id: number;
  name: string;
  phone?: string | null;
  email?: string | null;
  rewards_points?: {
    total_points: number;
    lifetime_earned?: number;
    lifetime_redeemed?: number;
  } | null;
}

export interface SaleItem {
  id?: number;
  variant_id: number;
  variant_name: string;
  variant_sku?: string;
  quantity: number;
  batch_id?: number;
  batch_number?: string;
  unit_price: number;
  sold_unit_price?: number;
  average_discount_amount?: number;
  special_discount_amount?: number;
  promotion_discount_amount?: number;
  applied_promotion_id?: number;
  applied_promotion?: {
    id: number;
    name: string;
    scope: string;
    discount_type: string;
    discount_value: number;
  } | null;
  tax_amount?: number;
  line_total: number;
  product_name: string;
  regular_price: number;
  wholesale_price?: number;
  image?: string;
  unit_name: string;
  /** The unit allows quantities like 1.5 (kg, litre) */
  unit_allows_decimals?: boolean;
  tax_percentage?: number;
  tax_method?: string; // "inclusive" or "exclusive"
  returned_quantity?: number; // Qty of this line returned across all returns
}

/** Stored API lines have Decimal strings and nested relations; cart inputs stay numeric. */
export interface SaleResponseItem {
  id?: number;
  variant_id: number;
  quantity: number;
  unit_price: number | string;
  sold_unit_price?: number | string;
  line_total: number | string;
  average_discount_amount?: number | string;
  special_discount_amount?: number | string;
  promotion_discount_amount?: number | string;
  tax_amount?: number | string;
  applied_promotion_id?: number | null;
  applied_promotion?: {
    id: number;
    name: string;
    scope: string;
    discount_type: string;
    discount_value: number | string;
  } | null;
  batch_id?: number | null;
  returned_quantity?: number;
  variant_name?: string;
  product_name?: string;
  variant_sku?: string | null;
  regular_price?: number | string;
  wholesale_price?: number | string | null;
  batch_number?: string;
  unit_name?: string;
  image?: string | null;
  tax_percentage?: number;
  tax_method?: string;
  variant?: {
    id: number;
    name: string;
    sku?: string | null;
    product?: { id: number; name: string };
    sale_unit?: { id: number; name: string } | null;
  };
  batch?: { id: number; batch_number: string } | null;
}

export interface SaleReturnRecord {
  id: number;
  return_number: string;
  return_date: string;
  total_refund: number | string;
  total_exchange: number | string;
  reason?: string | null;
}

export type SaleReturnStatus = "none" | "partially_returned" | "fully_returned";

export interface SaleReturnSummary {
  has_returns: boolean;
  return_count: number;
  total_refund: number;
  total_exchange: number;
  net_amount: number; // total_amount - refunds; the sale row itself is untouched
  status: SaleReturnStatus;
}

export interface Sale {
  id?: number;
  sale_number: string;
  customer_id?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_email?: string | null;
  promotion_id?: number | null;
  promotion?: {
    id: number;
    name: string;
    scope: string;
    discount_type: string;
    discount_value: number;
  } | null;
  branch_id: number;
  branch_name?: string;
  branch?: Branch; // Include branch object from Prisma relation
  user_id?: number;
  user_name?: string;
  user?: {
    // Include user object from Prisma relation
    id: number;
    name: string;
  };
  served_by_id?: number | null;
  served_by_name?: string;
  served_by?: {
    // Include served_by user object from Prisma relation
    id: number;
    name: string;
  } | null;
  customer?: Customer | null;
  sale_date: string;
  sale_type: SaleType;
  price_type: PriceType;
  subtotal: number | string;
  discount_type?: DiscountType;
  discount_amount: number | string; // Total discount amount for the sale
  promotion_discount: number | string; // Promotion discount (tracked separately for stats)
  shipping_cost: number | string;
  tax_amount: number | string;
  total_amount: number | string;
  payment_status: PaymentStatus;
  received_amount: number | string;
  change_amount?: number; // Derived in the UI; absent from stored API responses.
  notes?: string | null;
  converted_to_sale_id?: number | null; // For quotations: which sale it was converted to
  converted_at?: string | null; // For quotations: timestamp when converted to sale
  converted_from_quotations?: Array<{
    // For sales: original quotations if converted
    id: number;
    sale_number: string;
    created_at: string;
  }>;
  is_online_order?: boolean;
  delivery_partner?: string | null;
  delivery_partner_id?: number | null;
  cod_amount?: number | string;
  delivery_charge?: number | string;
  cod_fee?: number | string;
  partner_settlement_id?: number | null;
  online_order_status?: OnlineOrderStatus | string | null;
  /** Web and POS online orders in a shop with an Online branch hold their stock until Out for delivery */
  stock_mode?: "LEGACY_DEDUCTED" | "HOLD_THEN_DEDUCT";
  stock_state?: "HELD" | "OUT" | "NONE" | null;
  /** Present on orders placed on the web storefront; where to deliver and how it was paid */
  online_order_meta?: {
    source: string;
    payment_method: string;
    ship_address: string | null;
    ship_area: "INSIDE_DHAKA" | "OUTSIDE_DHAKA" | null;
    ship_district: string | null;
    ship_note: string | null;
  } | null;
  /** Set when a Pending order's stock hold ran out ("Hold expired"); confirming it holds the stock again */
  hold_expired_at?: string | null;
  /** Online Orders list: a claimed online payment the gateway never confirmed, on an order still unpaid */
  payment_unconfirmed?: boolean;
  is_delivery_later?: boolean;
  delivery_status?: "PENDING" | "DELIVERED" | "CANCELLED" | null;
  delivered_at?: string | null;
  items: SaleResponseItem[];
  payments?: SaleResponsePayment[]; // New: support for partial payments
  returns?: SaleReturnRecord[];
  return_summary?: SaleReturnSummary;
  deleted_at?: string | null;
  delete_reason?: string | null;
  deleted_by?: { id: number; name: string } | null;
  created_at?: string;
  updated_at?: string;
}

export interface SaleFormData {
  customer_id?: number;
  customer_name?: string;
  customer_phone?: string;
  customer_email?: string;
  applied_promotion_id?: number;
  branch_id: number;
  served_by_id?: number;
  quotation_id?: number; // For converting quotation to sale
  sale_type: SaleType;
  price_type: PriceType;
  discount_type?: DiscountType;
  discount_amount: number;
  shipping_cost: number;
  payment_status: PaymentStatus;
  received_amount: number;
  notes?: string;
  items: SaleItem[];
  payments?: SalePayment[]; // New: support for partial payments
  is_online_order?: boolean;
  online_order_status?: OnlineOrderStatus | string;
  is_delivery_later?: boolean;
}

export interface DailyTargetRow {
  product_id: number;
  product_name: string;
  variant_id: number;
  variant_name: string;
  sku?: string;
  daily_target: number;
  // Units sold, units handed back, and what is left of them
  gross_sold: number;
  returned: number;
  actual_sold: number;
  achievement_pct: number;
  gap: number;
  targeted_amount?: number;
  actual_amount?: number;
}

export interface DailyTargetReportResponse {
  date: string;
  branch_id?: number;
  branch_name?: string;
  rows: DailyTargetRow[];
  meta: {
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  };
  summary: {
    total_target: number;
    total_gross_sold: number;
    total_returned: number;
    total_sold: number;
    overall_achievement_pct: number;
    targeted_amount?: number; // NEW
    total_amount?: number; // NEW
    average_amount?: number;
  };
}
export enum PaymentMethod {
  CASH = "CASH",
  CARD = "CARD",
  CHEQUE = "CHEQUE",
  BANK_TRANSFER = "BANK_TRANSFER",
  MOBILE_MONEY = "MOBILE_MONEY",
  MFS = "MFS", // Mobile Financial Service
  CREDIT = "CREDIT",
  EXCHANGE = "EXCHANGE",
}

export enum PaymentStatus {
  PAID = "paid",
  PARTIAL = "partial",
  DUE = "due",
  CANCELLED = "cancelled",
}

export enum SaleType {
  SALE = "sale",
  QUOTATION = "quotation",
}

export enum PriceType {
  REGULAR = "regular",
  WHOLESALE = "wholesale",
}

export enum DiscountType {
  FLAT = "flat",
  PERCENTAGE = "percentage",
}

export enum TaxMethod {
  INCLUSIVE = "INCLUSIVE",
  EXCLUSIVE = "EXCLUSIVE",
}

export enum OnlineOrderStatus {
  PENDING = "PENDING",
  CONFIRMED = "CONFIRMED",
  PROCESSING = "PROCESSING",
  READY = "READY",
  OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY",
  DELIVERED = "DELIVERED",
  CANCELLED = "CANCELLED",
  RETURNED = "RETURNED",
}

export interface SaleListFilters {
  page?: number;
  limit?: number;
  search?: string;
  branch_id?: number;
  payment_method?: PaymentMethod;
  payment_status?: PaymentStatus;
  date_from?: string;
  date_to?: string;
  sort_by?: string;
  sort_order?: "asc" | "desc";
  source?: "pending" | "converted" | "quotation" | "direct"; // Unified filter: pending/converted for quotations, quotation/direct for sales
  status?: "active" | "deleted"; // 'deleted' lists soft-deleted sales
}

export interface SaleListResponse {
  data: Sale[];
  meta: {
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  };
  summary?: {
    total_sales: number;
    total_amount: number;
    total_received?: number;
    total_due?: number;
    average_sale: number;
    // Refunds booked against the sales in scope; the sale rows stay gross
    total_refund: number;
    return_count: number;
    net_amount: number;
  };
}

export interface ProductVariantForSale {
  id: number;
  name: string;
  sku?: string;
  barcode?: string;
  brand_id?: number | null;
  category_id?: number | null;
  category_name?: string;
  regular_price: number | string;
  wholesale_price?: number | string | null;
  image?: string | null;
  product_name: string;
  product_code?: string;
  unit_name: string;
  /** The unit allows quantities like 1.5 (kg, litre) */
  unit_allows_decimals?: boolean;
  tax_percentage: number;
  tax_method: string; // "inclusive" or "exclusive"
  /** Distinct storage locations of this variant's batches in the branch */
  locations?: string[];
  /** Units in the branch that can still be sold (stock minus reserved) */
  available_quantity?: number;
}

export interface InventoryBatch {
  id: number;
  batch_number: string;
  quantity: number;
  cost_price: number;
  expiry_date?: string;
  location?: string | null;
}

export interface Branch {
  id: number;
  name: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  is_main: boolean;
  is_warehouse: boolean;
}

export interface SalesStats {
  today_sales: number;
  today_amount: number;
  week_sales: number;
  week_amount: number;
  month_sales: number;
  month_amount: number;
  top_products: Array<{
    variant_id: number;
    variant_name: string;
    product_name: string;
    total_quantity: number;
    total_amount: number;
  }>;
}

export type PaymentType =
  | "BANGLADESH_BANK"
  | "SONALI_BANK_LIMITED"
  | "JANATA_BANK_LIMITED"
  | "AGRANI_BANK_LIMITED"
  | "RUPALI_BANK_LIMITED"
  | "BANGLADESH_KRISHI_BANK"
  | "RAJSHAHI_KRISHI_UNNAYAN_BANK"
  | "BANGLADESH_DEVELOPMENT_BANK_LIMITED"
  | "BASIC_BANK_LIMITED"
  | "ANSAR_VDP_UNNAYAN_BANK"
  | "KARMASANGSTHAN_BANK"
  | "AB_BANK_LIMITED"
  | "AL_ARAFAH_ISLAMI_BANK_LIMITED"
  | "BANGLADESH_COMMERCE_BANK_LIMITED"
  | "BANK_ASIA_LIMITED"
  | "BRAC_BANK_LIMITED"
  | "DHAKA_BANK_LIMITED"
  | "DUTCH_BANGLA_BANK_LIMITED"
  | "EASTERN_BANK_LIMITED"
  | "EXIM_BANK_LIMITED"
  | "FIRST_SECURITY_ISLAMI_BANK_LIMITED"
  | "ICB_ISLAMIC_BANK_LIMITED"
  | "IFIC_BANK_LIMITED"
  | "ISLAMI_BANK_BANGLADESH_LIMITED"
  | "JAMUNA_BANK_LIMITED"
  | "MEGHNA_BANK_LIMITED"
  | "MERCANTILE_BANK_LIMITED"
  | "MIDLAND_BANK_LIMITED"
  | "MUTUAL_TRUST_BANK_LIMITED"
  | "NATIONAL_BANK_LIMITED"
  | "NRB_BANK_LIMITED"
  | "NATIONAL_CREDIT_AND_COMMERCE_BANK_LIMITED"
  | "NRB_COMMERCIAL_BANK_LIMITED"
  | "ONE_BANK_LIMITED"
  | "PREMIER_BANK_LIMITED"
  | "PUBALI_BANK_LIMITED"
  | "SHAHJALAL_ISLAMI_BANK_LIMITED"
  | "SOCIAL_ISLAMI_BANK_LIMITED"
  | "SOUTH_BANGLA_AGRICULTURE_AND_COMMERCE_BANK_LIMITED"
  | "SOUTHEAST_BANK_LIMITED"
  | "STANDARD_BANK_LIMITED"
  | "THE_CITY_BANK_LIMITED"
  | "THE_FARMERS_BANK_LIMITED"
  | "TRUST_BANK_LIMITED"
  | "UNION_BANK_LIMITED"
  | "UNITED_COMMERCIAL_BANK_LIMITED"
  | "UTTARA_BANK_LIMITED"
  | "BANK_AL_FALAH_LIMITED"
  | "CITIBANK_N_A"
  | "COMMERCIAL_BANK_OF_CEYLON_LIMITED"
  | "HABIB_BANK_LIMITED"
  | "NATIONAL_BANK_OF_PAKISTAN"
  | "STANDARD_CHARTERED_BANK"
  | "STATE_BANK_OF_INDIA"
  | "THE_HONGKONG_AND_SHANGHAI_BANKING_CORPORATION_LTD"
  | "WOORI_BANK"
  | "ROCKET"
  | "BKASH"
  | "MYCASH"
  | "ISLAMI_BANK_MCASH"
  | "TRUST_AXIATA_PAY_TAP"
  | "FIRSTCASH"
  | "UPAY"
  | "OK_WALLET"
  | "RUPALI_BANK"
  | "TELECASH"
  | "ISLAMIC_WALLET"
  | "MEGHNA_PAY"
  | "NAGAD";

export interface SalePayment {
  id?: number;
  payment_method: PaymentMethod;
  amount: number;
  reference?: string;
  payment_type?: PaymentType;
  created_at?: string;
  updated_at?: string;
}

export interface PaymentMethodBreakdown {
  payment_method: string;
  total_amount: number;
  transaction_count: number;
}

export interface ProductSalesStats {
  variant_id: number;
  variant_name: string;
  product_name: string;
  sku?: string;
  quantity_sold: number;
  total_amount: number;
  average_unit_price: number;
  quantity_returned: number;
  refund_amount: number;
  /** Units and value of online orders cancelled in the period */
  quantity_cancelled?: number;
  cancelled_amount?: number;
  net_amount: number;
}

export interface DeliveryPartnerReportRow {
  partner_id: number;
  partner_name: string;
  orders_delivered: number;
  orders_returned: number;
  orders_on_the_way: number;
  cod_collected: number;
  charges: number;
  paid_over: number;
  paid_by_shop: number;
  /** Owed by the partner now; negative: the shop owes the partner; null on a branch report */
  balance: number | null;
}

export interface EODSummary {
  total_sales: number;
  total_amount: number;
  gross_subtotal?: number;
  total_discount?: number;
  total_tax?: number;
  total_shipping?: number;
  online_sales_count?: number;
  online_sales_amount?: number;
  offline_sales_count?: number;
  offline_sales_amount?: number;
  partner_delivery_charges?: number;
  shipping_margin?: number;
  total_transactions: number;
  total_collected?: number;
  real_money_collected?: number;
  period_sales_collected?: number;
  due_collected?: number;
  /** Money taken for online orders not counted as sales (not confirmed yet, or cancelled) */
  advance_collected?: number;
  /** Confirmed online orders cancelled in the period, taken off like returns */
  cancelled_orders_count?: number;
  cancelled_orders_amount?: number;
  total_due?: number;
  due_sales_count?: number;
  cash_sales: number;
  digital_sales?: number;
  reward_point_sales?: number;
  exchange_sales?: number;
  /** Paid by customers to a delivery partner; arrives with the partner's payout */
  delivery_partner_collected?: number;
  partner_payouts_received?: number;
  partner_payouts_cash?: number;
  partner_payments_made?: number;
  partner_payments_cash?: number;
  total_exchange_return?: number;
  unique_exchanges?: number;
  non_cash_sales: number;
  average_transaction_value: number;
  total_items_sold: number;
  unique_products_sold: number;
  operational_costs: number;
  // Returns booked in the period; sales above stay gross
  total_returns: number;
  total_refund: number;
  /** Full returned value: refunds, exchanges and cancelled due. */
  total_return_value?: number;
  due_reduced?: number;
  shipping_refunded?: number;
  credit_refunds?: number;
  total_items_returned: number;
  net_sale_amount: number;
  cash_refunds: number;
  digital_refunds?: number;
  /** Refunded to the gateway on cancelled web orders and confirmed in the period: off net money collected, not off net sale */
  cancel_refunds?: number;
  cancel_refunds_count?: number;
  /** Asked for in the period, not yet confirmed by the gateway: a note, never subtracted */
  pending_cancel_refunds?: number;
  pending_cancel_refunds_count?: number;
  net_cash_sales: number;
  net_money_collected?: number;
  net_operating_result: number;
  net_operating_cash_flow?: number;
}

export interface EODReportResponse {
  date: string;
  period: "day" | "month" | "all";
  period_start: string;
  period_end: string;
  branch_name?: string;
  summary: EODSummary;
  delivery_partners?: DeliveryPartnerReportRow[];
  payment_method_breakdown: PaymentMethodBreakdown[];
  return_payment_breakdown: PaymentMethodBreakdown[];
  cancel_refund_breakdown?: PaymentMethodBreakdown[];
  product_sales: ProductSalesStats[];
  hourly_sales: {
    hour: number;
    sales_count: number;
    total_amount: number;
  }[];
  payment_status_breakdown: {
    status: string;
    count: number;
    total_amount: number;
  }[];
  operational_costs: {
    id: number;
    name: string;
    amount: number;
    incurred_on: string;
    branch_name?: string;
  }[];
}

export interface DashboardAnalyticsSummary {
  // Gross totals: sale rows are never rewritten when a return happens
  weekly_total_sale: number;
  weekly_collected?: number;
  weekly_due?: number;
  weekly_transactions: number;
  weekly_cancelled_total?: number;
  today_cancelled_total?: number;
  weekly_return_cash_refunds?: number;
  weekly_cancel_refunds?: number;
  weekly_pending_cancel_refunds?: number;
  today_return_cash_refunds?: number;
  today_cancel_refunds?: number;
  today_pending_cancel_refunds?: number;
  weekly_returns_total: number;
  weekly_refunds_total?: number;
  weekly_exchanges_total?: number;
  weekly_returns_count: number;
  weekly_net_sale: number;
  today_total_sale: number;
  today_collected?: number;
  today_due?: number;
  today_transactions: number;
  today_returns_total: number;
  today_refunds_total?: number;
  today_exchanges_total?: number;
  today_returns_count: number;
  today_net_sale: number;
}

export interface DashboardSalesTrendPoint {
  date: string;
  sales_count: number;
  total_amount: number;
  returns_count: number;
  returns_amount: number;
  cancelled_amount?: number;
  net_amount: number;
}

export interface DashboardPaymentBreakdownPoint {
  payment_method: string;
  total_amount: number;
  transaction_count: number;
}

export interface DashboardReturnPaymentBreakdownPoint {
  payment_method: string;
  total_amount: number;
  transaction_count: number;
}

export interface DashboardTopProductPoint {
  variant_id: number;
  variant_name: string;
  product_name: string;
  sku?: string;
  total_quantity: number;
  total_amount: number;
}

export interface DashboardLowStockPoint {
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku?: string;
  alert_quantity: number;
  total_stock: number;
  shortage: number;
  affected_branch_name?: string;
}

export interface DashboardAnalyticsResponse {
  summary: DashboardAnalyticsSummary;
  weekly_sales_trend: DashboardSalesTrendPoint[];
  payment_method_breakdown: DashboardPaymentBreakdownPoint[];
  return_payment_breakdown: DashboardReturnPaymentBreakdownPoint[];
  cancel_refund_breakdown?: DashboardPaymentBreakdownPoint[];
  top_products: DashboardTopProductPoint[];
  low_stock: {
    total_critical_items: number;
    out_of_stock_items?: number;
    items: DashboardLowStockPoint[];
  };
  expiring_items: {
    total_expiring_items: number;
    items: Array<{
      batch_id: number;
      product_name: string;
      variant_name: string;
      batch_number: string;
      quantity: number;
      expiry_date: string;
      branch_name?: string;
    }>;
  };
}

/** API payments serialize Prisma Decimals; submitted payment amounts remain numeric. */
export interface SaleResponsePayment extends Omit<
  SalePayment,
  "amount" | "reference" | "payment_type"
> {
  amount: number | string;
  reference?: string | null;
  payment_type?: PaymentType | null;
}

/** What cancelling a website order would do (D-120) */
export interface CancelPreview {
  is_web: boolean;
  already_cancelled: boolean;
  received_amount: number;
  gateway: {
    gateway: string;
    label: string;
    amount_left: number;
    can_refund: boolean;
  } | null;
  other_amount: number;
  points_to_return: number;
  can_refund_permission: boolean;
  needs_choice: boolean;
}

/** What a cancel did with the money and the points */
export interface CancelResult {
  choice: "REFUND_TO_GATEWAY" | "NO_REFUND" | null;
  received_amount: number;
  refund: {
    id: number | null;
    status: string;
    amount: number;
    gateway: string | null;
    message: string | null;
  } | null;
  other_amount: number;
  points_returned: number;
}
