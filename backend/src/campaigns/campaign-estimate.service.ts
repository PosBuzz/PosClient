import { Injectable } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { SmsCreditService } from '../sms/sms-credit.service';
import { SmsPricingService } from '../sms/sms-pricing.service';
import { SmsSenderService } from '../sms/sms-sender.service';
import { formatTaka, routeFor } from '../sms/sms-routes';
import { contentWarnings, sampleText } from './campaign-input';
import { SegmentService } from './segment.service';
import { shortUrl } from './short-link';

export interface EstimateInput {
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
  ) {}

  /** Live count and cost of an audience and text, before the campaign exists or while it is edited (PLAN 23.3) */
  async estimate(consumerId: number, draft: EstimateInput) {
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
