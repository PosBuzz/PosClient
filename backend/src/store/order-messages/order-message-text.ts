/**
 * The words of the automatic order messages (D-111). Pure: no database, no clock. Plain ASCII on purpose: `Tk` instead of the
 * taka sign keeps an SMS in the cheap 160-character segments (the same choice as the invoice SMS).
 */

export interface OrderLine {
  name: string;
  quantity: number;
}

/** `Tk 1,234.50` */
export const takaText = (amount: number | string) =>
  `Tk ${Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/** Most characters of the item list in an SMS; the rest is "+N more", so a big order does not become a five-part message */
export const SMS_ITEMS_MAX = 90;

/** `2 x Red shirt, 1 x Cap`, shortened to fit `max` characters with "+N more" */
export function itemsText(lines: OrderLine[], max = SMS_ITEMS_MAX): string {
  const parts = lines.map((line) => `${line.quantity} x ${line.name.trim()}`);
  let text = '';
  for (let i = 0; i < parts.length; i += 1) {
    const candidate = text ? `${text}, ${parts[i]}` : parts[i];
    const remaining = parts.length - i - 1;
    const suffix = remaining > 0 ? `, +${remaining} more` : '';
    if (candidate.length + suffix.length > max) {
      if (i > 0) return `${text}, +${parts.length - i} more`;
      // A single long name: cut it, keep the count of the rest
      const room = Math.max(8, max - suffix.length - 3);
      return `${parts[0].slice(0, room)}...${suffix}`;
    }
    text = candidate;
  }
  return text;
}

export interface PlacedFacts {
  shop: string;
  number: string;
  lines: OrderLine[];
  total: number;
  /** What the customer pays the courier */
  payOnDelivery: number;
}

export interface PaidFacts {
  shop: string;
  number: string;
  amount: number;
  /** The gateway's transaction id, or the send-money reference the customer gave */
  reference: string | null;
  /** The order is paid in full (a part payment says what is still due) */
  due: number;
}

export const placedSms = (f: PlacedFacts) =>
  `${f.shop}: order ${f.number} received. ${itemsText(f.lines)}. Total ${takaText(f.total)}. Pay ${takaText(f.payOnDelivery)} on delivery.`;

export const paidSms = (f: PaidFacts) =>
  `${f.shop}: ${takaText(f.amount)} received for order ${f.number}.${f.reference ? ` Ref ${f.reference}.` : ''}${f.due > 0 ? ` Still due ${takaText(f.due)}.` : ' Paid in full.'} Thank you.`;

export const placedEmail = (f: PlacedFacts) => ({
  subject: `${f.shop}: we received your order ${f.number}`,
  heading: `Thank you for your order ${f.number}`,
  paragraphs: [
    `${f.shop} received your order.`,
    ...f.lines.map((line) => `${line.quantity} x ${line.name.trim()}`),
    `Total: ${takaText(f.total)}`,
    `Please pay ${takaText(f.payOnDelivery)} to the courier when your order arrives.`,
  ],
  footer: `Sent for ${f.shop} through PosBuzz. Reply to this email to reach the shop.`,
});

export const paidEmail = (f: PaidFacts) => ({
  subject: `${f.shop}: payment received for order ${f.number}`,
  heading: `We received your payment`,
  paragraphs: [
    `${f.shop} received ${takaText(f.amount)} for order ${f.number}.`,
    ...(f.reference ? [`Transaction: ${f.reference}`] : []),
    f.due > 0
      ? `Still to pay: ${takaText(f.due)}.`
      : 'Your order is paid in full. Thank you.',
  ],
  footer: `Sent for ${f.shop} through PosBuzz. Reply to this email to reach the shop.`,
});
