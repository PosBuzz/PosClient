export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** One small, table-free, dependency-free layout for every system mail. `paragraphs` are plain text (escaped here). */
export function renderEmail(options: {
  subject: string;
  heading: string;
  paragraphs: string[];
  /** A short value shown large, such as a sign-in code */
  highlight?: string;
  /** A button-style link (the invoice link); the plain text part carries the full address */
  action?: { label: string; url: string };
  footer?: string;
}): RenderedEmail {
  const footer =
    options.footer ??
    'If you did not expect this email, you can ignore it. Never share a code with anyone.';
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1f2933">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px">
<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(options.heading)}</h1>
${options.paragraphs.map((p) => `<p style="font-size:15px;line-height:1.5;margin:0 0 12px">${escapeHtml(p)}</p>`).join('\n')}
${options.action ? `<p style="margin:20px 0"><a href="${escapeHtml(options.action.url)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;font-size:15px;padding:12px 22px;border-radius:6px">${escapeHtml(options.action.label)}</a></p>` : ''}
${options.highlight ? `<p style="font-size:32px;letter-spacing:8px;font-weight:bold;text-align:center;margin:20px 0">${escapeHtml(options.highlight)}</p>` : ''}
<p style="font-size:12px;color:#6b7280;margin:20px 0 0">${escapeHtml(footer)}</p>
</div></body></html>`;
  const text = [
    options.heading,
    '',
    ...options.paragraphs,
    ...(options.action
      ? ['', `${options.action.label}: ${options.action.url}`]
      : []),
    ...(options.highlight ? ['', options.highlight] : []),
    '',
    footer,
  ].join('\n');
  return { subject: options.subject, html, text };
}
