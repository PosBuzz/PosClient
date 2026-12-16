import { Injectable } from '@nestjs/common';
import { FEATURE_KEYS } from '../common/features/feature-keys';
import { FeatureService } from '../common/features/feature.service';
import { PrismaService } from '../prisma/prisma.service';
import { dhakaInstant, dhakaParts } from './dhaka-time';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** A mail handed to the queue but not yet logged still counts for this long (a stuck one must not count for ever) */
const PENDING_WINDOW_MS = 24 * 3600 * 1000;

export interface EmailAllowance {
  /** The plan's emails per calendar month (Asia/Dhaka); null = no limit */
  limit: number | null;
  used: number;
  /** What is left this month; null when there is no limit */
  remaining: number | null;
  /** `YYYY-MM`, the Dhaka month being counted */
  month: string;
  /** The Dhaka day the count starts again, `YYYY-MM-DD` */
  resets_on: string;
  /** The same day as "1 January", for sentences */
  resets_text: string;
}

export const formatCount = (n: number) => n.toLocaleString('en-US');

/**
 * The monthly email allowance (D-120). A plan feature `messaging.monthly_email_allowance` whose number is the emails a shop may
 * send in a calendar month (Asia/Dhaka). No plan row, or a blank number, means no limit: every plan that existed before the
 * feature keeps sending as it did.
 *
 * What counts: campaign mail only, that is `email_logs` rows of the `campaign` stream with the shop's id that the provider took
 * (SENT, DELIVERED, BOUNCED, COMPLAINED; FAILED and SUPPRESSED did not go out), plus mail a run has just handed to the queue
 * that is not logged yet (an accepted recipient, or an automation firing handed to the queue, with no such log row in the last day),
 * so a fast run cannot outrun the log. Automation emails (D-132) count like campaign emails: they are on the same stream.
 * What never counts and is never blocked: sign-in and two-step codes, invoices and receipts, order messages, the campaign test
 * send (all `transactional` stream) and anything else that is not a campaign email.
 */
@Injectable()
export class EmailAllowanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly features: FeatureService,
  ) {}

  async status(
    consumerId: number,
    now: Date = new Date(),
  ): Promise<EmailAllowance> {
    const feature = (await this.features.list(consumerId)).find(
      (f) => f.key === FEATURE_KEYS.messagingMonthlyEmailAllowance,
    );
    const limit = feature?.limit ?? null;
    const parts = dhakaParts(now);
    const start = dhakaInstant(parts.year, parts.month, 1);
    const nextYear = parts.month === 12 ? parts.year + 1 : parts.year;
    const nextMonth = parts.month === 12 ? 1 : parts.month + 1;
    const end = dhakaInstant(nextYear, nextMonth, 1);
    const used =
      limit === null ? 0 : await this.used(consumerId, start, end, now);
    return {
      limit,
      used,
      remaining: limit === null ? null : Math.max(0, limit - used),
      month: `${parts.year}-${String(parts.month).padStart(2, '0')}`,
      resets_on: `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`,
      resets_text: `1 ${MONTH_NAMES[nextMonth - 1]}`,
    };
  }

  private async used(
    consumerId: number,
    start: Date,
    end: Date,
    now: Date,
  ): Promise<number> {
    const pendingFrom = new Date(
      Math.max(start.getTime(), now.getTime() - PENDING_WINDOW_MS),
    );
    const [row] = await this.prisma.$queryRaw<{ used: bigint }[]>`
      SELECT (
        (SELECT COUNT(*) FROM email_logs l
          WHERE l.consumer_id = ${consumerId} AND l.stream = 'campaign'
            AND l.status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED')
            AND l.created_at >= ${start} AND l.created_at < ${end})
        +
        (SELECT COUNT(*) FROM campaign_recipients r
          WHERE r.consumer_id = ${consumerId} AND r.email IS NOT NULL AND r.status = 'ACCEPTED'
            AND r.created_at >= ${pendingFrom} AND r.created_at < ${end}
            AND NOT EXISTS (
              SELECT 1 FROM email_logs l
               WHERE l.recipient_id = r.id AND l.status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED')))
        +
        (SELECT COUNT(*) FROM automation_occurrences o
          WHERE o.consumer_id = ${consumerId} AND o.status = 'DONE' AND o.email_handed_at IS NOT NULL
            AND o.email_handed_at >= ${pendingFrom} AND o.email_handed_at < ${end}
            AND NOT EXISTS (
              SELECT 1 FROM email_logs l
               WHERE l.automation_occurrence_id = o.id AND l.status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED')))
      ) AS used`;
    return Number(row?.used ?? 0);
  }

  /** The sentence shown when nothing more can be sent this month */
  usedUpMessage(allowance: EmailAllowance): string {
    return `Your plan's email allowance for this month is used up (${formatCount(allowance.used)} of ${formatCount(allowance.limit ?? 0)}). Campaign emails can be sent again from ${allowance.resets_text}.`;
  }
}
