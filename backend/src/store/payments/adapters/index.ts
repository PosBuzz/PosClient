import { PaymentGatewayId } from '@prisma/client';
import { PaymentGatewayAdapter } from '../gateway-adapter';
import { aamarpayAdapter } from './aamarpay.adapter';
import { bkashAdapter } from './bkash.adapter';
import { epsAdapter } from './eps.adapter';
import { paystationAdapter } from './paystation.adapter';
import { portwalletAdapter } from './portwallet.adapter';
import { shurjopayAdapter } from './shurjopay.adapter';
import { sslcommerzAdapter } from './sslcommerz.adapter';

export const ADAPTERS: Record<PaymentGatewayId, PaymentGatewayAdapter> = {
  SSLCOMMERZ: sslcommerzAdapter,
  BKASH: bkashAdapter,
  AAMARPAY: aamarpayAdapter,
  SHURJOPAY: shurjopayAdapter,
  PORTWALLET: portwalletAdapter,
  EPS: epsAdapter,
  PAYSTATION: paystationAdapter,
};

/** `sslcommerz` / `bkash` / ... as written in URLs, or null */
export function adapterBySlug(slug: string): PaymentGatewayAdapter | null {
  return Object.values(ADAPTERS).find((a) => a.id === slug) ?? null;
}
