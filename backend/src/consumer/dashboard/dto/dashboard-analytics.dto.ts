import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';

export type PeriodType = 'daily' | 'weekly' | 'monthly';

export class DashboardAnalyticsDto {
  @IsOptional()
  @Transform(({ value }) => {
    if (value === '' || value === null || value === undefined) return undefined;
    const parsed = Number(value);
    return isNaN(parsed) ? undefined : parsed;
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branch_id?: number;

  @IsOptional()
  @IsIn(['daily', 'weekly', 'monthly'])
  payment_period?: PeriodType;

  @IsOptional()
  @IsIn(['daily', 'weekly', 'monthly'])
  return_payment_period?: PeriodType;

  @IsOptional()
  @IsIn(['daily', 'weekly', 'monthly'])
  top_products_period?: PeriodType;
}

export interface DashboardSummary {
  // Gross figures — sale rows are never rewritten when a return happens
  weekly_total_sale: number;
  /** Money collected net of refunds: taken off are Returns cash/digital refunds (`weekly_return_cash_refunds`) and gateway refunds of cancelled web orders (`weekly_cancel_refunds`), as End of Day's net money collected does */
  weekly_collected?: number;
  /** Cash and digital money paid back for Returns dated that week; already taken off `weekly_collected` */
  weekly_return_cash_refunds: number;
  weekly_due?: number;
  weekly_transactions: number;
  /** Confirmed online orders cancelled in the window (D-091) */
  weekly_cancelled_total?: number;
  /** Refunded to the gateway on cancelled web orders and confirmed that week; already taken off `weekly_collected` (D-134) */
  weekly_cancel_refunds: number;
  /** Requested that week and not yet confirmed by the gateway: a note, never subtracted */
  weekly_pending_cancel_refunds: number;
  weekly_returns_total: number;
  weekly_refunds_total?: number;
  weekly_exchanges_total?: number;
  weekly_returns_count: number;
  weekly_net_sale: number;
  today_total_sale: number;
  /** Money collected net of refunds, see `weekly_collected` */
  today_collected?: number;
  /** Cash and digital money paid back for Returns dated today; already taken off `today_collected` */
  today_return_cash_refunds: number;
  today_due?: number;
  today_transactions: number;
  today_cancelled_total?: number;
  today_cancel_refunds: number;
  today_pending_cancel_refunds: number;
  today_returns_total: number;
  today_refunds_total?: number;
  today_exchanges_total?: number;
  today_returns_count: number;
  today_net_sale: number;
}

export interface SalesTrendPoint {
  date: string;
  sales_count: number;
  total_amount: number;
  returns_count: number;
  returns_amount: number;
  cancelled_amount?: number;
  net_amount: number;
}

export interface PaymentBreakdownPoint {
  payment_method: string;
  total_amount: number;
  transaction_count: number;
}

export interface ReturnPaymentBreakdownPoint {
  payment_method: string;
  total_amount: number;
  transaction_count: number;
}

export interface TopProductPoint {
  variant_id: number;
  variant_name: string;
  product_name: string;
  sku?: string;
  total_quantity: number;
  total_amount: number;
}

export interface LowStockPoint {
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku?: string;
  alert_quantity: number;
  total_stock: number;
  shortage: number;
  affected_branch_name?: string;
}

export interface ExpiringItemPoint {
  batch_id: number;
  product_name: string;
  variant_name: string;
  batch_number: string | null;
  quantity: number;
  expiry_date: string;
  branch_name?: string;
}

export interface DashboardAnalyticsResponse {
  summary: DashboardSummary;
  weekly_sales_trend: SalesTrendPoint[];
  payment_method_breakdown: PaymentBreakdownPoint[];
  return_payment_breakdown: ReturnPaymentBreakdownPoint[];
  /** Cancelled web orders refunded to the gateway in the payment period, by method (the received lines stay gross) */
  cancel_refund_breakdown: PaymentBreakdownPoint[];
  top_products: TopProductPoint[];
  low_stock: {
    total_critical_items: number;
    out_of_stock_items: number;
    items: LowStockPoint[];
  };
  expiring_items: {
    total_expiring_items: number;
    items: ExpiringItemPoint[];
  };
}
