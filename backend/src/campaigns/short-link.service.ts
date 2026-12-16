import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { SmsComplianceService } from '../sms/sms-compliance.service';
import { EmailOptOutService } from './email-opt-out.service';
import {
  generateShortToken,
  isPlausibleShortToken,
  offerTarget,
  SHORT_LINK_VALID_DAYS,
  shortUrl,
} from './short-link';

type Db = Prisma.TransactionClient | PrismaService;

/** Link-preview and crawler visits are not a customer clicking */
const BOT =
  /bot|crawl|spider|preview|facebookexternalhit|whatsapp|slurp|monitor/i;

export type ClickResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'unsubscribe'; shop_name: string }
  | null;

interface LinkOwner {
  consumerId: number;
  campaignId?: number | null;
  automationId?: number | null;
  recipientId?: bigint | null;
  customerId?: number | null;
  phone?: string | null;
  /** An email unsubscribe link stops this address (lower-case) */
  email?: string | null;
}

/** Short tracked links `<base>/c/<token>` (PLAN 23.4): count clicks per recipient and open the offer page or the unsubscribe page */
@Injectable()
export class ShortLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly compliance: SmsComplianceService,
    private readonly emailOptOuts: EmailOptOutService,
  ) {}

  /** A tracked link to the shop's offer page. `code` is added to the page address when the recipient has a single-use code. */
  async createOffer(
    db: Db,
    owner: LinkOwner,
    targetUrl: string,
    code: string | null,
    now: Date = new Date(),
  ): Promise<string> {
    return this.create(db, owner, 'OFFER', offerTarget(targetUrl, code), now);
  }

  /** A link to the page where the customer stops messages from this shop */
  async createUnsubscribe(
    db: Db,
    owner: LinkOwner & ({ phone: string } | { email: string }),
    now: Date = new Date(),
  ): Promise<string> {
    return this.create(db, owner, 'UNSUBSCRIBE', null, now);
  }

  /**
   * A visit to a link. A customer's click is counted (a crawler's is not) and the visitor goes to the offer page; an
   * unsubscribe link only shows its page, because opting out is done by the button on it, never by opening the link.
   */
  async click(
    token: string,
    userAgent: string | undefined,
    now: Date = new Date(),
  ): Promise<ClickResult> {
    const link = await this.live(token, now);
    if (!link) return null;
    if (link.kind === 'UNSUBSCRIBE') {
      const shop = await this.prisma.consumer.findUnique({
        where: { id: link.consumer_id },
        select: { company_name: true },
      });
      return { kind: 'unsubscribe', shop_name: shop?.company_name ?? '' };
    }
    if (!(userAgent && BOT.test(userAgent))) {
      await this.prisma.$transaction([
        this.prisma.shortLink.update({
          where: { id: link.id },
          data: {
            click_count: { increment: 1 },
            last_clicked_at: now,
            first_clicked_at: link.first_clicked_at ?? now,
          },
        }),
        this.prisma.linkClick.create({
          data: {
            consumer_id: link.consumer_id,
            short_link_id: link.id,
            clicked_at: now,
            user_agent: userAgent?.slice(0, 200) ?? null,
          },
        }),
      ]);
    }
    return { kind: 'redirect', url: link.target_url as string };
  }

  /** The customer pressed the button on the unsubscribe page: the number goes on the shop's opt-out list */
  async unsubscribe(
    token: string,
    now: Date = new Date(),
  ): Promise<{ shop_name: string } | null> {
    const link = await this.live(token, now);
    if (!link || link.kind !== 'UNSUBSCRIBE' || !(link.phone || link.email)) {
      return null;
    }
    // A link made for an email campaign stops that address; one made for an SMS stops that number
    if (link.email) {
      await this.emailOptOuts.optOut(
        link.consumer_id,
        link.email,
        'UNSUBSCRIBE_LINK',
      );
    } else {
      await this.compliance.optOut(
        link.consumer_id,
        link.phone as string,
        'UNSUBSCRIBE_LINK',
      );
    }
    await this.prisma.shortLink.update({
      where: { id: link.id },
      data: {
        click_count: { increment: 1 },
        last_clicked_at: now,
        first_clicked_at: link.first_clicked_at ?? now,
      },
    });
    const shop = await this.prisma.consumer.findUnique({
      where: { id: link.consumer_id },
      select: { company_name: true },
    });
    return { shop_name: shop?.company_name ?? '' };
  }

  /** The public address of a token */
  urlFor(token: string): string {
    return shortUrl(this.config.shortLinkBaseUrl, token);
  }

  private async live(token: string, now: Date) {
    if (!isPlausibleShortToken(token)) return null;
    const link = await this.prisma.shortLink.findUnique({ where: { token } });
    if (!link || link.expires_at.getTime() <= now.getTime()) return null;
    return link;
  }

  private async create(
    db: Db,
    owner: LinkOwner,
    kind: 'OFFER' | 'UNSUBSCRIBE',
    target: string | null,
    now: Date,
  ): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const token = generateShortToken();
      try {
        await db.shortLink.create({
          data: {
            consumer_id: owner.consumerId,
            token,
            kind,
            target_url: target,
            campaign_id: owner.campaignId ?? null,
            automation_id: owner.automationId ?? null,
            recipient_id: owner.recipientId ?? null,
            customer_id: owner.customerId ?? null,
            phone: owner.phone ?? null,
            email: owner.email ?? null,
            expires_at: new Date(
              now.getTime() + SHORT_LINK_VALID_DAYS * 86_400_000,
            ),
          },
        });
        return shortUrl(this.config.shortLinkBaseUrl, token);
      } catch (error) {
        const clash =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        if (!clash) throw error;
      }
    }
    throw new Error('Could not make a short link token.');
  }
}
