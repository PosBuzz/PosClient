import { escapeHtml } from '../email/templates/layout';

const STYLE = `*{box-sizing:border-box}body{margin:0;background:#f3f4f6;color:#111827;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.wrap{max-width:480px;margin:0 auto;padding:24px 16px}.card{background:#fff;border-radius:12px;padding:24px;box-shadow:0 1px 3px rgba(0,0,0,.08);text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#4b5563;margin:0 0 16px}button{background:#111827;color:#fff;border:0;border-radius:8px;padding:13px 22px;font-size:16px;font-weight:600;cursor:pointer;width:100%}`;

const shell = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><div class="wrap"><div class="card">${body}</div></div></body></html>`;

/** The page an unsubscribe link opens: nothing happens until the button is pressed (link scanners open links too) */
export function renderUnsubscribePage(
  shopName: string,
  action: string,
): string {
  const shop = escapeHtml(shopName || 'this shop');
  return shell(
    'Stop messages',
    `<h1>Stop messages from ${shop}?</h1><p>You will no longer receive promotional SMS from ${shop}.</p><form method="post" action="${escapeHtml(action)}"><button type="submit">Yes, stop messages</button></form>`,
  );
}

export function renderUnsubscribed(shopName: string): string {
  const shop = escapeHtml(shopName || 'this shop');
  return shell(
    'Messages stopped',
    `<h1>Done</h1><p>You will not receive promotional SMS from ${shop} any more.</p>`,
  );
}

export function renderLinkGone(): string {
  return shell(
    'Link not available',
    `<h1>This link is no longer available</h1><p>It may have expired. Please contact the shop if you need help.</p>`,
  );
}
