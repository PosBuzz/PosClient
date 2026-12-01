import {
  CAMPAIGN_EMAIL_BODY_MAX,
  fromWithShopName,
  looksLikeEmail,
  paragraphsOf,
  renderCampaignEmail,
  unsubscribeHeaders,
} from './campaign-email';
import { validateCampaign } from './campaign-input';

const input = (over = {}) => ({
  name: 'Eid',
  kind: 'ONE_TIME' as const,
  channel: 'EMAIL' as const,
  subject: 'Eid at {shop_name}',
  body: 'Come in.',
  template_id: null,
  segment_id: null,
  sender_id: null,
  promotion_id: null,
  unique_codes: false,
  offer_url: null,
  opt_out_link: false,
  start_at: null,
  end_at: null,
  send_minute: null,
  recurrence: null,
  ...over,
});

describe('campaign email', () => {
  it('[BE-ECAMP-001] a blank line starts a paragraph and line breaks inside one are kept', () => {
    expect(paragraphsOf('One\r\n\r\n\r\nTwo\nstill two\n\n  \nThree ')).toEqual(
      ['One', 'Two\nstill two', 'Three'],
    );
    expect(paragraphsOf('   ')).toEqual([]);
  });

  it('[BE-ECAMP-002] every campaign email ends with a visible unsubscribe link in the html and the text, and what the shop typed is escaped', () => {
    const mail = renderCampaignEmail({
      subject: 'Hello',
      shop: 'Rina & Co <b>',
      body: 'Hi <script>alert(1)</script>\n\nSee https://shop.example/offer?a=1&b=2 today',
      unsubscribeUrl: 'https://s.example/c/AbCdEfGhIj',
    });
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('Rina &amp; Co &lt;b&gt;');
    expect(mail.html).toContain(
      '<a href="https://s.example/c/AbCdEfGhIj" style="color:#6b7280">Unsubscribe</a>',
    );
    // a web address in the text becomes a link, with its ampersand escaped
    expect(mail.html).toContain(
      '<a href="https://shop.example/offer?a=1&amp;b=2"',
    );
    expect(mail.text).toContain('Unsubscribe: https://s.example/c/AbCdEfGhIj');
    expect(mail.text).toContain(
      'You are getting this email because you shop at',
    );
    expect(mail.subject).toBe('Hello');
  });

  it('[BE-ECAMP-003] the one-click headers are the RFC 8058 pair', () => {
    expect(
      unsubscribeHeaders('https://api.example/api/v1/public/c/AbC/unsubscribe'),
    ).toEqual({
      'List-Unsubscribe':
        '<https://api.example/api/v1/public/c/AbC/unsubscribe>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('[BE-ECAMP-004] the shop name is the From display name on the platform address, with quotes and angle brackets removed; no name keeps the configured From', () => {
    expect(
      fromWithShopName(
        'PosBuzz <no-reply@mail.posbuzz.store>',
        'Rina "Fashion" <Shop>',
      ),
    ).toBe('"Rina Fashion Shop" <no-reply@mail.posbuzz.store>');
    expect(fromWithShopName('no-reply@mail.posbuzz.store', 'Flamingo')).toBe(
      '"Flamingo" <no-reply@mail.posbuzz.store>',
    );
    expect(
      fromWithShopName('PosBuzz <no-reply@mail.posbuzz.store>', '"<>"'),
    ).toBe('PosBuzz <no-reply@mail.posbuzz.store>');
  });

  it('[BE-ECAMP-005] only addresses that look like an address are mailed', () => {
    for (const ok of ['a@b.co', 'ann.lee+eid@example.test']) {
      expect(looksLikeEmail(ok)).toBe(true);
    }
    for (const bad of [
      '',
      'ann',
      'ann@',
      '@b.co',
      'a b@c.de',
      'a@b',
      'a@b.c',
      'a@<b>.co',
    ]) {
      expect(looksLikeEmail(bad)).toBe(false);
    }
  });

  it('[BE-ECAMP-006] an email campaign is valid with a subject and a text up to 5000 characters; SMS rules stay as they were', () => {
    expect(validateCampaign(input())).toEqual([]);
    expect(
      validateCampaign(input({ body: 'x'.repeat(CAMPAIGN_EMAIL_BODY_MAX) })),
    ).toEqual([]);
    expect(
      validateCampaign(
        input({ body: 'x'.repeat(CAMPAIGN_EMAIL_BODY_MAX + 1) }),
      ),
    ).toEqual(['The message may be at most 5000 characters.']);
    expect(validateCampaign(input({ subject: ' ' }))).toEqual([
      'Write the subject of the email.',
    ]);
    expect(validateCampaign(input({ subject: null }))).toEqual([
      'Write the subject of the email.',
    ]);
    expect(validateCampaign(input({ sender_id: 'PosBuzz' }))).toEqual([
      'An email campaign has no SMS sender ID.',
    ]);
    // an SMS campaign: the old 670 limit, no subject
    const sms = input({ channel: 'SMS', subject: null });
    expect(validateCampaign({ ...sms, body: 'x'.repeat(671) })).toEqual([
      'The message may be at most 670 characters.',
    ]);
    expect(validateCampaign({ ...sms, subject: 'Hi' })).toEqual([
      'Only an email campaign has a subject.',
    ]);
  });
});
