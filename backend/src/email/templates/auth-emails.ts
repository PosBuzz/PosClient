import { RenderedEmail, renderEmail } from './layout';

export type CodePurpose = 'login' | 'confirm-email' | 'toggle-two-factor';

const PURPOSE_COPY: Record<
  CodePurpose,
  { subject: string; heading: string; intro: string }
> = {
  login: {
    subject: 'Your PosBuzz sign-in code',
    heading: 'Your sign-in code',
    intro: 'Use this code to finish signing in to PosBuzz.',
  },
  'confirm-email': {
    subject: 'Confirm your email to keep your account secure',
    heading: 'Confirm your email',
    intro:
      'Enter this code in PosBuzz to confirm that this address can receive mail. After that, two-step login protects your account.',
  },
  'toggle-two-factor': {
    subject: 'Your PosBuzz security code',
    heading: 'Confirm a security change',
    intro:
      'Use this code to confirm the change to your two-step login setting.',
  },
};

/** The email that carries a 6-digit code. `minutes` is how long the code works. */
export function codeEmail(
  purpose: CodePurpose,
  code: string,
  minutes: number,
): RenderedEmail {
  const copy = PURPOSE_COPY[purpose];
  return renderEmail({
    subject: copy.subject,
    heading: copy.heading,
    paragraphs: [
      copy.intro,
      `The code works for ${minutes} minutes and only once.`,
    ],
    highlight: code,
  });
}

export type SecurityNotice =
  | { kind: 'two-factor-enabled'; by: 'you' | 'an administrator' }
  | { kind: 'two-factor-disabled'; by: 'you' | 'an administrator' }
  | { kind: 'two-factor-reset'; by: 'an administrator' | 'the server operator' }
  | { kind: 'email-changed'; newEmail: string };

/** A notice that a security setting changed, so a hijacked change does not go unnoticed */
export function securityNoticeEmail(notice: SecurityNotice): RenderedEmail {
  switch (notice.kind) {
    case 'two-factor-enabled':
      return renderEmail({
        subject: 'Two-step login was turned on for your PosBuzz account',
        heading: 'Two-step login is on',
        paragraphs: [
          `Two-step login was turned on for your account by ${notice.by}.`,
          'From now on you will enter a code from your email each time you sign in.',
        ],
        footer:
          'If you did not expect this, contact your administrator or PosBuzz support.',
      });
    case 'two-factor-disabled':
      return renderEmail({
        subject: 'Two-step login was turned off for your PosBuzz account',
        heading: 'Two-step login is off',
        paragraphs: [
          `Two-step login was turned off for your account by ${notice.by}.`,
          'If this was not you, sign in, change your password and contact your administrator or PosBuzz support.',
        ],
        footer: 'This message was sent for your safety.',
      });
    case 'two-factor-reset':
      return renderEmail({
        subject: 'Your PosBuzz two-step login was reset',
        heading: 'Two-step login was reset',
        paragraphs: [
          `${notice.by === 'the server operator' ? 'The server operator' : 'An administrator'} reset the two-step login of your account.`,
          'Sign in with your password, then confirm your email again to switch two-step login back on.',
        ],
        footer:
          'If you did not ask for this, contact your administrator or PosBuzz support.',
      });
    case 'email-changed':
      return renderEmail({
        subject: 'The email address of your PosBuzz account was changed',
        heading: 'Your account email was changed',
        paragraphs: [
          `An administrator changed the email address of your account to ${notice.newEmail}.`,
          'You will need to confirm the new address the next time you sign in.',
        ],
        footer:
          'If you did not expect this, contact your administrator or PosBuzz support.',
      });
  }
}
