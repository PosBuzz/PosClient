import { Injectable } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { SmsCreditService } from '../sms/sms-credit.service';
import { SmsPricingService } from '../sms/sms-pricing.service';
import { SmsSenderService } from '../sms/sms-sender.service';
import { formatTaka, routeFor } from '../sms/sms-routes';
import { contentWarnings, sampleText } from './campaign-input';
import type { ContentWarning } from '../sms/sms-compliance';
import { EmailAllowanceService, formatCount } from './email-allowance.service';
import { SegmentService } from './segment.service';
import { shortUrl } from './short-link';

export interface EstimateInput {
  channel?: 'SMS' | 'EMAIL';
  body?: string;
  segment_id?: number | null;
  sender_id?: string | null;
  opt_out_link?: boolean;
}

@Injectable()
export class CampaignEstimateService {
  constructor(
    private readonly segments: SegmentService,
    private readonly pricing: SmsPricingService,
    private readonly credit: SmsCreditService,
    private readonly senders: SmsSenderService,
    private readonly config: ConfigService,
    private readonly allowances: EmailAllowanceService,
  ) {}

  /**
   * An email campaign (D-112): who it reaches (a customer with a usable address, not unsubscribed, not bounced or complained). Email
   * is not charged, so every money field is 0: the price of email is not decided (PLAN Q4) and none is invented here.
   */
  private async estimateEmail(consumerId: number, draft: EstimateInput) {
    const filter = draft.segment_id
      ? (await this.segments.get(consumerId, draft.segment_id)).filter
      : null;
    const counted = await this.segments.emailCount(consumerId, filter);
    const allowance = await this.allowances.status(consumerId);
    // The campaign sends up to what is left and then pauses (D-120), so say how many of the audience that is
    const willSend =
      allowance.remaining === null
        ? counted.reachable
        : Math.min(counted.reachable, allowance.remaining);
    const unsent = counted.reachable - willSend;
    return {
      email_allowance: {
        ...allowance,
        audience: counted.reachable,
        will_send: willSend,
        fits: unsent === 0,
        message:
          allowance.limit === null
            ? null
            : allowance.remaining === 0
              ? this.allowances.usedUpMessage(allowance)
              : unsent > 0
                ? `Only ${formatCount(allowance.remaining ?? 0)} emails are left this month. This campaign sends to the first ${formatCount(willSend)} of ${formatCount(counted.reachable)} people, then pauses. The rest can be sent after the allowance resets on ${allowance.resets_text}.`
                : `Fits in what is left this month (${formatCount(allowance.remaining ?? 0)} emails).`,
      },
      channel: 'EMAIL' as const,
      audience: {
        reachable: counted.reachable,
        opted_out: counted.held_back,
      },
      sender: null,
      sender_problem: null,
      sample_text: '',
      segments: 0,
      encoding: null,
      unit_poisha: 0,
      per_message_poisha: 0,
      estimated_total_poisha: 0,
      balance_poisha: 0,
      shortfall_poisha: 0,
      shortfall_text: null,
      warnings: [] as ContentWarning[],
    };
  }

  /** Live count and cost of an audience and text, before the campaign exists or while it is edited (PLAN 23.3) */
  async estimate(consumerId: number, draft: EstimateInput) {
    if (draft.channel === 'EMAIL') return this.estimateEmail(consumerId, draft);
    const body = draft.body ?? '';
    const filter = draft.segment_id
      ? (await this.segments.get(consumerId, draft.segment_id)).filter
      : { mode: 'FILTER' as const };
    const audience = await this.segments.count(consumerId, filter);
    const resolved = await this.senders.resolve(
      consumerId,
      'P',
      draft.sender_id ?? undefined,
      this.config.smsProvider === 'mock'
        ? this.config.smsDefaultSenderId
        : null,
    );
    const text = sampleText({
      body,
      opt_out_link: draft.opt_out_link ?? false,
      linkLength: shortUrl(this.config.shortLinkBaseUrl, 'x').length,
    });
    const masked = resolved.ok ? resolved.sender.masked : false;
    const quote = await this.pricing.quote(
      consumerId,
      routeFor(masked, 'P'),
      text,
    );
    const total = quote.totalPoisha * audience.reachable;
    const balance = (await this.credit.balance(consumerId)).balancePoisha;
    return {
      audience,
      sender: resolved.ok ? resolved.sender.id : null,
      sender_problem: resolved.ok ? null : resolved.reason,
      sample_text: text,
      segments: quote.segments,
      encoding: quote.encoding,
      unit_poisha: quote.unitPoisha,
      per_message_poisha: quote.totalPoisha,
      estimated_total_poisha: total,
      balance_poisha: balance,
      shortfall_poisha: Math.max(0, total - balance),
      shortfall_text:
        total > balance
          ? `You need ${formatTaka(total - balance)} more.`
          : null,
      warnings: contentWarnings(text),
    };
  }
}
