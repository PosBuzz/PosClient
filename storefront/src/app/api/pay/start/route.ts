import { forwardPost, isPaymentStart } from '@/lib/forward';
import { parsePaymentStart } from '@/lib/requests';

/** Starts (or tries again) the gateway payment of an order the customer names by number and phone (storefront-api.md 4.12) */
export const POST = (request: Request) =>
  forwardPost(request, {
    path: '/payments/start',
    parse: parsePaymentStart,
    accept: isPaymentStart,
    fallback: 'We could not start the payment. Please try again or contact the shop.',
  });
