import { codeEmail, securityNoticeEmail } from './auth-emails';
import { escapeHtml } from './layout';

describe('email templates', () => {
  it('[BE-EMAIL-040] a code email carries the code in text and html, and its lifetime', () => {
    const mail = codeEmail('login', '042917', 10);
    expect(mail.text).toContain('042917');
    expect(mail.html).toContain('042917');
    expect(mail.text).toContain('10 minutes');
    expect(mail.subject).toContain('sign-in');
    expect(codeEmail('confirm-email', '111111', 10).subject).toMatch(
      /Confirm your email/,
    );
  });

  it('[BE-EMAIL-041] escapes markup, so a name or address cannot inject html', () => {
    expect(escapeHtml('<b a="1">&\'')).toBe(
      '&lt;b a=&quot;1&quot;&gt;&amp;&#39;',
    );
    const mail = securityNoticeEmail({
      kind: 'email-changed',
      newEmail: '<script>x</script>@e.com',
    });
    expect(mail.html).not.toContain('<script>');
    expect(mail.text).toContain('<script>');
  });

  it('[BE-EMAIL-042] every security notice has a subject that says what changed', () => {
    expect(
      securityNoticeEmail({ kind: 'two-factor-enabled', by: 'you' }).subject,
    ).toMatch(/turned on/);
    expect(
      securityNoticeEmail({
        kind: 'two-factor-disabled',
        by: 'an administrator',
      }).subject,
    ).toMatch(/turned off/);
    expect(
      securityNoticeEmail({
        kind: 'two-factor-reset',
        by: 'the server operator',
      }).text,
    ).toContain('server operator');
  });
});
