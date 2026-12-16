import { escapeHtml } from '../email/templates/layout';

/**
 * The body of a campaign email (D-112). Pure. The shop writes plain text: a blank line starts a new paragraph. Every campaign email
 * carries a visible unsubscribe link in its footer, whatever the text says (Gmail and Yahoo bulk-sender rules, PLAN 21.1).
 */

export const CAMPAIGN_SUBJECT_MAX = 150;
/** The longest email text the editor accepts */
export const CAMPAIGN_EMAIL_BODY_MAX = 5000;

export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

const linkify = (escaped: string) =>
  escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    (url) => `<a href="${url}" style="color:#111827">${url}</a>`,
  );

export interface CampaignEmailInput {
  subject: string;
  shop: string;
  body: string;
  /** The visible link in the footer; also what `{unsubscribe_link}` becomes */
  unsubscribeUrl: string;
  /** Name shown above the footer so the customer knows why they got it */
  reason?: string;
}

export function renderCampaignEmail(input: CampaignEmailInput) {
  const paragraphs = paragraphsOf(input.body);
  const reason =
    input.reason ??
    `You are getting this email because you shop at ${input.shop}.`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1f2933">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px">
<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(input.shop)}</h1>
${paragraphs
  .map(
    (paragraph) =>
      `<p style="font-size:15px;line-height:1.5;margin:0 0 12px;white-space:pre-line">${linkify(escapeHtml(paragraph))}</p>`,
  )
  .join('\n')}
<p style="font-size:12px;color:#6b7280;margin:24px 0 0">${escapeHtml(reason)} <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#6b7280">Unsubscribe</a></p>
</div></body></html>`;
  const text = [
    input.shop,
    '',
    ...paragraphs.flatMap((paragraph) => [paragraph, '']),
    reason,
    `Unsubscribe: ${input.unsubscribeUrl}`,
  ].join('\n');
  return { subject: input.subject, html, text };
}

/** `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058): the one-click opt-out Gmail and Yahoo require of bulk mail */
export function unsubscribeHeaders(
  oneClickUrl: string,
): Record<string, string> {
  return {
    'List-Unsubscribe': `<${oneClickUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

/** The shop's name as the From display name, on the platform's sending address (PLAN 21.1) */
export function fromWithShopName(configured: string, shop: string): string {
  const address = /<([^>]+)>/.exec(configured)?.[1] ?? configured;
  const name = shop.replace(/["<>\r\n]/g, '').trim();
  return name ? `"${name}" <${address}>` : configured;
}

/** A plausible address; the real check is the provider's bounce, but the obviously broken ones are not sent */
export const looksLikeEmail = (value: string) =>
  /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(value.trim());
