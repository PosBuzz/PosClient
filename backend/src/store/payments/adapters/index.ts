import { PaymentGatewayId } from '@prisma/client';
import { PaymentGatewayAdapter } from '../gateway-adapter';
import { bkashAdapter } from './bkash.adapter';
import { sslcommerzAdapter } from './sslcommerz.adapter';

export const ADAPTERS: Record<PaymentGatewayId, PaymentGatewayAdapter> = {
  SSLCOMMERZ: sslcommerzAdapter,
  BKASH: bkashAdapter,
};

/** `sslcommerz` / `bkash` as written in URLs, or null */
export function adapterBySlug(slug: string): PaymentGatewayAdapter | null {
  return Object.values(ADAPTERS).find((a) => a.id === slug) ?? null;
}
