import { forwardPost, isQuoteResponse } from '@/lib/forward';
import { parseQuoteRequest } from '@/lib/requests';

export const POST = (request: Request) =>
  forwardPost(request, {
    path: '/quote',
    parse: parseQuoteRequest,
    accept: isQuoteResponse,
    fallback: 'We could not price your cart. Please try again.',
  });
