import { analyzeContent } from '../sms/sms-compliance';
import { validateRecurrence } from './campaign-schedule';
import {
  extractVariables,
  SAMPLE_VALUES,
  renderTemplate,
  validateBody,
  withOptOutLine,
} from './campaign-template';
import { isHttpUrl } from './short-link';
import {
  CAMPAIGN_EMAIL_BODY_MAX,
  CAMPAIGN_SUBJECT_MAX,
} from './campaign-email';

/** The variables a subject line may hold */
export const SUBJECT_VARIABLES = ['customer_name', 'shop_name'];

/** What a campaign screen sends. Dates are ISO text; minutes are after midnight in Dhaka. */
export interface CampaignInput {
  name: string;
  kind: 'ONE_TIME' | 'PERIOD' | 'RECURRING';
  /** SMS (the default) or EMAIL (D-112) */
  channel: 'SMS' | 'EMAIL';
  /** Email only: the subject line, with the same variables as the text */
  subject: string | null;
  body: string;
  template_id: number | null;
  segment_id: number | null;
  sender_id: string | null;
  promotion_id: number | null;
  unique_codes: boolean;
  offer_url: string | null;
  opt_out_link: boolean;
  start_at: Date | null;
  end_at: Date | null;
  send_minute: number | null;
  recurrence: unknown;
}

/** The problems with the parts every campaign and automation shares: text, offer, codes */
export function validateMessageParts(input: {
  body: string;
  offer_url: string | null;
  unique_codes: boolean;
  promotion_id: number | null;
  /** Longer than an SMS for an email */
  max_length?: number;
}): string[] {
  const problems: string[] = [];
  if (input.offer_url !== null && !isHttpUrl(input.offer_url)) {
    problems.push(
      'The offer page address must start with http:// or https://.',
    );
  }
  if (input.unique_codes && input.promotion_id === null) {
    problems.push('Choose the promotion the single-use codes belong to.');
  }
  problems.push(
    ...validateBody(input.body, {
      hasOfferUrl: input.offer_url !== null,
      hasUniqueCodes: input.unique_codes && input.promotion_id !== null,
      maxLength: input.max_length,
    }),
  );
  return problems;
}

export function validateCampaign(input: CampaignInput): string[] {
  const email = input.channel === 'EMAIL';
  const problems = validateMessageParts({
    ...input,
    max_length: email ? CAMPAIGN_EMAIL_BODY_MAX : undefined,
  });
  if (!input.name.trim()) problems.push('Give the campaign a name.');
  if (email) {
    const subject = (input.subject ?? '').trim();
    if (!subject) problems.push('Write the subject of the email.');
    if (subject.length > CAMPAIGN_SUBJECT_MAX) {
      problems.push(
        `The subject may be at most ${CAMPAIGN_SUBJECT_MAX} characters.`,
      );
    }
    if (/[\r\n]/.test(input.subject ?? '')) {
      problems.push('The subject must be on one line.');
    }
    for (const name of extractVariables(input.subject ?? '')) {
      if (!SUBJECT_VARIABLES.includes(name)) {
        problems.push(
          `{${name}} cannot be used in the subject. Use {customer_name} or {shop_name}.`,
        );
      }
    }
    if (input.sender_id) {
      problems.push('An email campaign has no SMS sender ID.');
    }
  } else if (input.subject) {
    problems.push('Only an email campaign has a subject.');
  }
  if (input.kind === 'PERIOD') {
    if (!input.start_at || !input.end_at) {
      problems.push('Choose the first and last day.');
    }
    if (
      input.send_minute === null ||
      input.send_minute < 0 ||
      input.send_minute > 1439
    ) {
      problems.push('Choose the time of day it is sent.');
    }
  }
  if (input.kind === 'RECURRING') {
    problems.push(...validateRecurrence(input.recurrence));
  }
  if (input.start_at && input.end_at && input.end_at < input.start_at) {
    problems.push('The last day is before the first day.');
  }
  return problems;
}

/** The text as a customer would see it, with sample values: for the cost preview and the screen */
export function sampleText(input: {
  body: string;
  opt_out_link: boolean;
  linkLength: number;
}): string {
  const link = `${'h'.repeat(Math.max(input.linkLength - 10, 0))}/c/AbCdEfGhIj`;
  const values = { ...SAMPLE_VALUES, offer_link: link, unsubscribe_link: link };
  let text = renderTemplate(input.body, values);
  if (input.opt_out_link && !input.body.includes('{unsubscribe_link}')) {
    text = withOptOutLine(text, link);
  }
  return text;
}

export const contentWarnings = (text: string) => analyzeContent(text);
