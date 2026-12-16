/**
 * Removes anything that looks like a credential from a gateway answer before it is stored or logged (PLAN 9 item 5).
 * Matching is by key name, at any depth, so a field a gateway adds later is still caught when it is named like a secret.
 */
const SECRET_KEY =
  /pass|secret|token|signature|sign$|verify_key|verify_sign|app_key|authorization|store_id|api[_-]?key/i;

export const REDACTED = '[removed]';

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return REDACTED;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => redact(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = SECRET_KEY.test(key) ? REDACTED : redact(inner, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 500) {
    return value.slice(0, 500);
  }
  return value;
}

/** The text the screen may show of a secret: `••••` and its last four characters, nothing when it is short */
export function maskSecret(value: string): string {
  return value.length >= 8 ? `••••${value.slice(-4)}` : '••••';
}

/** Customer details a gateway's answer may carry: kept out of what is stored for support as well as the keys */
const PERSONAL_KEY =
  /card|phone|mobile|msisdn|payer|account|email|address|add\d|name$|^name$|city|post_?code|zip|ip$/i;

/** The shop's account id under another name: aamarPay's check answer repeats the store id as `merchant_id` */
const ACCOUNT_KEY = /^merchant_?id$/i;

/** `redact`, and also the customer's own details (the order already holds them): for answers that echo the buyer back */
export function redactAnswer(value: unknown, depth = 0): unknown {
  if (depth > 6) return REDACTED;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => redactAnswer(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] =
        SECRET_KEY.test(key) || PERSONAL_KEY.test(key) || ACCOUNT_KEY.test(key)
          ? REDACTED
          : redactAnswer(inner, depth + 1);
    }
    return out;
  }
  return redact(value, depth);
}
