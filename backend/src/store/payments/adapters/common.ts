import { GatewayError } from '../gateway-adapter';

/** A hosted payment page address the gateway gave us: only an https (or, for a local mock, http) address is followed */
export function checkoutUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return url.toString();
    }
  } catch {
    // falls through
  }
  throw new GatewayError('The payment gateway gave an address we cannot use.');
}

/** The first line of a gateway answer that is a plain string, for matching words only; never shown */
export function reasonText(body: Record<string, unknown>): string {
  const parts = [body.value, body.message, body.error, body.msg, body.result];
  return parts.filter((p) => typeof p === 'string').join(' ');
}
