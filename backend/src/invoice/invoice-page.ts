import { escapeHtml } from '../email/templates/layout';
import type { PublicInvoice } from './invoice-public.service';

const amount = (invoice: PublicInvoice['invoice'], value: number) => {
  const text = value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return invoice.currency_position === 'after'
    ? `${text} ${invoice.currency_symbol}`
    : `${invoice.currency_symbol}${text}`;
};

const STATUS_LABEL: Record<string, string> = {
  paid: 'Paid',
  partial: 'Partly paid',
  due: 'Payment due',
};

const STYLE = `
*{box-sizing:border-box}body{margin:0;background:#f3f4f6;color:#111827;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
.wrap{max-width:640px;margin:0 auto;padding:16px}
.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.head{display:flex;gap:14px;align-items:center;border-bottom:1px solid #e5e7eb;padding-bottom:14px;margin-bottom:14px}
.head img{width:56px;height:56px;object-fit:contain;border-radius:8px}
h1{font-size:19px;margin:0}.muted{color:#6b7280;font-size:13px}
.row{display:flex;justify-content:space-between;gap:12px;padding:4px 0}
.row.total{font-weight:700;font-size:17px;border-top:1px solid #e5e7eb;margin-top:6px;padding-top:10px}
.item{padding:10px 0;border-bottom:1px solid #f3f4f6}.item:last-child{border-bottom:0}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:13px;font-weight:600}
.paid{background:#dcfce7;color:#166534}.partial{background:#fef3c7;color:#92400e}.due{background:#fee2e2;color:#991b1b}
.btn{display:block;text-align:center;background:#111827;color:#fff;text-decoration:none;padding:13px;border-radius:8px;font-weight:600;margin-top:16px}
.returns{background:#fff7ed;border-radius:8px;padding:10px 12px;margin-top:14px;font-size:14px}
.gone{text-align:center;padding:48px 20px}
`;

const shell = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><div class="wrap">${body}</div></body></html>`;

/** Shown for a link that is unknown, revoked, expired or whose sale was deleted: they are deliberately indistinguishable */
export function renderInvoiceGone(): string {
  return shell(
    'Invoice not available',
    `<div class="card gone"><h1>This invoice is no longer available</h1><p class="muted">The link may have expired or the invoice was removed. Please contact the shop if you need a copy.</p></div>`,
  );
}

/** The invoice as a mobile-first page with no script: it matches the receipt PDF (same data) and links to it */
export function renderInvoicePage(
  data: PublicInvoice,
  pdfHref: string,
): string {
  const { shop, invoice } = data;
  const contact = [shop.branch_name, shop.address, shop.phone, shop.email]
    .filter(Boolean)
    .map(escapeHtml)
    .join(' · ');
  const logo = /^https?:\/\//i.test(shop.logo_url)
    ? `<img src="${escapeHtml(shop.logo_url)}" alt="">`
    : '';
  const items = invoice.items
    .map(
      (
        item,
      ) => `<div class="item"><div class="row"><span>${escapeHtml(item.name)}${item.variant ? ` <span class="muted">${escapeHtml(item.variant)}</span>` : ''}</span><strong>${escapeHtml(amount(invoice, item.line_total))}</strong></div>
<div class="muted">${item.quantity} × ${escapeHtml(amount(invoice, item.unit_price))}${item.discount ? ` · discount ${escapeHtml(amount(invoice, item.discount))}` : ''}${item.returned_quantity ? ` · ${item.returned_quantity} returned` : ''}</div></div>`,
    )
    .join('');
  const line = (label: string, value: number, hideZero = false) =>
    hideZero && !value
      ? ''
      : `<div class="row"><span>${label}</span><span>${escapeHtml(amount(invoice, value))}</span></div>`;
  const returns = data.returns.length
    ? `<div class="returns"><strong>Returns and exchanges</strong>${data.returns
        .map(
          (record) =>
            `<div class="row"><span>${escapeHtml(record.number)} · ${escapeHtml(record.date.slice(0, 10))}</span><span>${record.refund ? `refund ${escapeHtml(amount(invoice, record.refund))}` : ''}${record.exchange ? ` exchange ${escapeHtml(amount(invoice, record.exchange))}` : ''}</span></div>`,
        )
        .join(
          '',
        )}<div class="row"><strong>Total after returns</strong><strong>${escapeHtml(amount(invoice, data.net_total))}</strong></div></div>`
    : '';
  const status = STATUS_LABEL[invoice.payment_status] ?? 'Payment due';
  const body = `<div class="card">
<div class="head">${logo}<div><h1>${escapeHtml(shop.name)}</h1><div class="muted">${contact}</div></div></div>
<div class="row"><span class="muted">Invoice</span><strong>${escapeHtml(invoice.number)}</strong></div>
<div class="row"><span class="muted">Date</span><span>${escapeHtml(invoice.date.slice(0, 10))}</span></div>
${invoice.customer_name ? `<div class="row"><span class="muted">Customer</span><span>${escapeHtml(invoice.customer_name)}</span></div>` : ''}
<div style="margin:12px 0"><span class="badge ${escapeHtml(invoice.payment_status)}">${escapeHtml(status)}</span></div>
${items}
<div style="margin-top:8px">
${line('Subtotal', invoice.subtotal)}${line('Discount', -invoice.discount, true)}${line('Shipping', invoice.shipping, true)}${line('Tax', invoice.tax, true)}
<div class="row total"><span>Total</span><span>${escapeHtml(amount(invoice, invoice.total))}</span></div>
${line('Paid', invoice.paid)}${invoice.due > 0 ? `<div class="row"><strong>Amount due</strong><strong>${escapeHtml(amount(invoice, invoice.due))}</strong></div>` : ''}
</div>${returns}
${invoice.notes ? `<p class="muted">${escapeHtml(invoice.notes)}</p>` : ''}
<a class="btn" href="${escapeHtml(pdfHref)}">Download PDF</a>
${invoice.footer ? `<p class="muted" style="white-space:pre-line">${escapeHtml(invoice.footer)}</p>` : ''}
</div>`;
  return shell(`Invoice ${invoice.number} · ${shop.name}`, body);
}
