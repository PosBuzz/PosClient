/**
 * Message text with variables (PLAN section 23.3). Pure: no database, no clock.
 */

export const TEMPLATE_VARIABLES = [
  'customer_name',
  'shop_name',
  'points',
  'due_amount',
  'last_purchase_date',
  'coupon_code',
  'offer_link',
  'unsubscribe_link',
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

/** What the editor offers as buttons, with a plain description */
export const TEMPLATE_VARIABLE_HELP: Record<TemplateVariable, string> = {
  customer_name: "The customer's name",
  shop_name: 'Your shop name',
  points: "The customer's reward points",
  due_amount: 'What the customer still owes (taka)',
  last_purchase_date: "The date of the customer's last purchase",
  coupon_code: "The customer's own single-use promo code",
  offer_link: 'A tracked link to your offer page',
  unsubscribe_link: 'A link the customer can use to stop messages',
};

/** The longest text the editor accepts; ten segments of Bangla */
export const MAX_BODY_LENGTH = 670;

const TOKEN = /\{([a-z_]+)\}/g;
const NAME_FALLBACK = 'গ্রাহক';

export function extractVariables(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(TOKEN)) found.add(match[1]);
  return [...found];
}

export interface BodyContext {
  /** The campaign has an offer page, so `{offer_link}` has something to open */
  hasOfferUrl: boolean;
  /** The campaign makes a promo code per recipient, so `{coupon_code}` has a value */
  hasUniqueCodes: boolean;
  /** Longest text: an SMS is held to ten segments, an email (D-112) is longer. Default: the SMS limit. */
  maxLength?: number;
}

/** The problems with a message text (empty when it is fine). Unknown variables are mistakes, never sent as typed. */
export function validateBody(body: string, context: BodyContext): string[] {
  const problems: string[] = [];
  const text = body.trim();
  if (!text) return ['Write the message.'];
  const max = context.maxLength ?? MAX_BODY_LENGTH;
  if (text.length > max) {
    problems.push(`The message may be at most ${max} characters.`);
  }
  for (const name of extractVariables(text)) {
    if (!(TEMPLATE_VARIABLES as readonly string[]).includes(name)) {
      problems.push(`{${name}} is not a known variable.`);
    }
  }
  const used = extractVariables(text);
  if (used.includes('offer_link') && !context.hasOfferUrl) {
    problems.push('{offer_link} needs an offer page address.');
  }
  if (used.includes('coupon_code') && !context.hasUniqueCodes) {
    problems.push(
      '{coupon_code} needs "a single-use code for each customer" to be on, with a promotion chosen.',
    );
  }
  return problems;
}

export type TemplateValues = Partial<Record<TemplateVariable, string | null>>;

/** Fills the variables. A missing value becomes empty (the name falls back to a neutral Bangla word), never `undefined`. */
export function renderTemplate(body: string, values: TemplateValues): string {
  return body.replace(TOKEN, (whole, name: string) => {
    if (!(TEMPLATE_VARIABLES as readonly string[]).includes(name)) return whole;
    const value = values[name as TemplateVariable];
    if (name === 'customer_name') return value?.trim() || NAME_FALLBACK;
    return value ?? '';
  });
}

/** The opt-out line added to promotional SMS when the shop turns it on (PLAN 22.4 and 27.4 Q12d) */
export function withOptOutLine(body: string, link: string): string {
  return `${body.trimEnd()}\nসদস্যতা বাতিল: ${link}`;
}

/** Sample values the editor uses for its live preview */
export const SAMPLE_VALUES: Record<TemplateVariable, string> = {
  customer_name: 'রিমা',
  shop_name: 'আপনার দোকান',
  points: '120',
  due_amount: '350',
  last_purchase_date: '12 Nov 2026',
  coupon_code: 'EID1A2B3C',
  offer_link: 'https://shop.posbuzz.com/c/Ab3dE9xYz',
  unsubscribe_link: 'https://shop.posbuzz.com/c/Zy9xE3dBa',
};
