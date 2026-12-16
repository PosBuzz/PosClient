import { Injectable } from '@nestjs/common';
import { SmsOptOutSource } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const normalise = (email: string) => email.trim().toLowerCase();

/**
 * A customer's "no more marketing email from this shop" (D-112), per shop like the SMS opt-out list. Campaign mail honours it;
 * transactional mail (invoice, order messages) does not, the same split as for SMS. A bounce or a complaint is a different list
 * (`email_suppressions`, for the whole platform) and `EmailService` checks that one.
 */
@Injectable()
export class EmailOptOutService {
  constructor(private readonly prisma: PrismaService) {}

  async isOptedOut(consumerId: number, email: string): Promise<boolean> {
    const row = await this.prisma.emailOptOut.findUnique({
      where: {
        consumer_id_email: { consumer_id: consumerId, email: normalise(email) },
      },
      select: { id: true },
    });
    return row !== null;
  }

  /** Adding an address twice changes nothing */
  async optOut(
    consumerId: number,
    email: string,
    source: SmsOptOutSource = 'UNSUBSCRIBE_LINK',
  ): Promise<{ email: string; added: boolean }> {
    const address = normalise(email);
    const result = await this.prisma.emailOptOut.createMany({
      data: [{ consumer_id: consumerId, email: address, source }],
      skipDuplicates: true,
    });
    return { email: address, added: result.count > 0 };
  }
}
