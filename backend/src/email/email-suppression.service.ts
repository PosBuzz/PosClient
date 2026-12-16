import { Injectable } from '@nestjs/common';
import { EmailLogStatus, EmailSuppressionReason } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const normalizeEmail = (email: string): string =>
  email.trim().toLowerCase();

/** What a delivery event from the provider says (Resend: email.delivered / email.bounced / email.complained) */
export interface DeliveryEvent {
  type: 'delivered' | 'bounced' | 'complained';
  providerMessageId: string | null;
  /** Recipient addresses of the original mail */
  recipients: string[];
  /** For a bounce: the provider's bounce type, e.g. `Permanent`, `Transient`, `Undetermined` */
  bounceType?: string;
  detail?: string;
}

/**
 * The suppression list of docs/online-store/PLAN.md section 21.1: an address that bounced permanently or complained is
 * never emailed again, and shop admins and super-admins on that list are surfaced to the super-admin.
 *
 * Decision: only a PERMANENT bounce suppresses. A transient bounce (mailbox full, server down) is logged and the next
 * mail may still go, because suppressing on one soft failure would lock a real user out of sign-in codes.
 */
@Injectable()
export class EmailSuppressionService {
  constructor(private readonly prisma: PrismaService) {}

  async isSuppressed(email: string): Promise<boolean> {
    const row = await this.prisma.emailSuppression.findUnique({
      where: { email: normalizeEmail(email) },
      select: { id: true },
    });
    return row !== null;
  }

  /** Adds an address, or counts one more event on it. Safe to call twice for the same event. */
  async suppress(
    email: string,
    reason: EmailSuppressionReason,
    detail?: string,
    providerEmailId?: string | null,
  ): Promise<void> {
    const normalized = normalizeEmail(email);
    await this.prisma.emailSuppression.upsert({
      where: { email: normalized },
      create: {
        email: normalized,
        reason,
        detail,
        provider_email_id: providerEmailId ?? null,
      },
      update: {
        last_event_at: new Date(),
        event_count: { increment: 1 },
        detail,
      },
    });
  }

  /** Applies one verified provider event: updates the send log and the suppression list. */
  async handleDeliveryEvent(event: DeliveryEvent): Promise<void> {
    const status: EmailLogStatus =
      event.type === 'delivered'
        ? 'DELIVERED'
        : event.type === 'bounced'
          ? 'BOUNCED'
          : 'COMPLAINED';
    if (event.providerMessageId) {
      // A delivered event arriving after a bounce must not overwrite the bad news
      await this.prisma.emailLog.updateMany({
        where: {
          provider_message_id: event.providerMessageId,
          ...(event.type === 'delivered'
            ? { status: { in: ['SENT', 'DELIVERED'] } }
            : {}),
        },
        data: { status, error: event.detail ?? null },
      });
    }
    if (event.type === 'complained') {
      for (const recipient of event.recipients) {
        await this.suppress(
          recipient,
          'COMPLAINED',
          event.detail,
          event.providerMessageId,
        );
      }
    } else if (
      event.type === 'bounced' &&
      (event.bounceType ?? '').toLowerCase() === 'permanent'
    ) {
      for (const recipient of event.recipients) {
        await this.suppress(
          recipient,
          'BOUNCED',
          event.detail,
          event.providerMessageId,
        );
      }
    }
  }

  /**
   * Shop admins (role `is_admin`) and super-admins whose address is on the suppression list. They cannot receive
   * sign-in codes, so a super-admin must fix the address (PLAN 21.2 "Before enforcing").
   */
  async listFlaggedAdmins() {
    const suppressed = await this.prisma.emailSuppression.findMany({
      select: { email: true, reason: true, last_event_at: true, id: true },
    });
    if (suppressed.length === 0) return [];
    const byEmail = new Map(suppressed.map((row) => [row.email, row]));
    const emails = [...byEmail.keys()];
    const [shopAdmins, superAdmins] = await Promise.all([
      this.prisma.$queryRaw<
        {
          id: number;
          email: string;
          name: string;
          consumer_id: number;
          company_name: string;
        }[]
      >`SELECT u.id, u.email, u.name, u.consumer_id, c.company_name
        FROM users u
        JOIN roles r ON r.id = u.role_id
        JOIN consumers c ON c.id = u.consumer_id
        WHERE r.is_admin = true AND c.deleted_at IS NULL AND lower(u.email) = ANY(${emails}::text[])
        ORDER BY u.consumer_id, u.id`,
      this.prisma.$queryRaw<{ id: number; email: string; name: string }[]>`
        SELECT id, email, name FROM super_admins WHERE lower(email) = ANY(${emails}::text[]) ORDER BY id`,
    ]);
    const flag = (email: string) => {
      const row = byEmail.get(normalizeEmail(email))!;
      return {
        suppression_id: row.id,
        reason: row.reason,
        last_event_at: row.last_event_at,
      };
    };
    return [
      ...superAdmins.map((admin) => ({
        kind: 'super_admin' as const,
        id: admin.id,
        name: admin.name,
        email: admin.email,
        consumer_id: null,
        company_name: null,
        ...flag(admin.email),
      })),
      ...shopAdmins.map((admin) => ({
        kind: 'shop_admin' as const,
        id: admin.id,
        name: admin.name,
        email: admin.email,
        consumer_id: admin.consumer_id,
        company_name: admin.company_name,
        ...flag(admin.email),
      })),
    ];
  }

  /** Lifts a suppression (a super-admin confirmed the mailbox works again). Returns false when there was none. */
  async remove(id: number): Promise<boolean> {
    const result = await this.prisma.emailSuppression.deleteMany({
      where: { id },
    });
    return result.count > 0;
  }
}
