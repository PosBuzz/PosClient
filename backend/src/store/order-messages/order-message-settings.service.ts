import { BadRequestException, Injectable } from '@nestjs/common';
import { StoreMessageSetting } from '@prisma/client';
import { FEATURE_KEYS } from '../../common/features/feature-keys';
import { FeatureService } from '../../common/features/feature.service';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SmsPricingService } from '../../sms/sms-pricing.service';
import { routeFor } from '../../sms/sms-routes';
import { SmsSenderService } from '../../sms/sms-sender.service';
import { paidSms, placedSms } from './order-message-text';

export type OrderMessageSwitch =
  | 'cod_sms'
  | 'cod_email'
  | 'paid_sms'
  | 'paid_email';

export const SMS_SWITCHES: readonly OrderMessageSwitch[] = [
  'cod_sms',
  'paid_sms',
];
export const EMAIL_SWITCHES: readonly OrderMessageSwitch[] = [
  'cod_email',
  'paid_email',
];

const OFF = {
  cod_sms: false,
  cod_email: false,
  paid_sms: false,
  paid_email: false,
};

const toView = (row: StoreMessageSetting | null) => ({
  cod_sms: row?.cod_sms ?? OFF.cod_sms,
  cod_email: row?.cod_email ?? OFF.cod_email,
  paid_sms: row?.paid_sms ?? OFF.paid_sms,
  paid_email: row?.paid_email ?? OFF.paid_email,
});

/** The switches of the automatic order messages (D-111): all off until the shop turns one on */
@Injectable()
export class OrderMessageSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly features: FeatureService,
    private readonly config: ConfigService,
    private readonly pricing: SmsPricingService,
    private readonly senders: SmsSenderService,
  ) {}

  /** What one example message costs this shop: parts and price on the transactional route, like the invoice screen shows */
  private async sample(consumerId: number, text: string, masked: boolean) {
    const quote = await this.pricing.quote(
      consumerId,
      routeFor(masked, 'T'),
      text,
    );
    return {
      text,
      segments: quote.segments,
      encoding: quote.encoding,
      unit_poisha: quote.unitPoisha,
      per_message_poisha: quote.totalPoisha,
    };
  }

  async view(consumerId: number) {
    const [row, consumer, hasSms, hasEmail] = await Promise.all([
      this.prisma.storeMessageSetting.findUnique({
        where: { consumer_id: consumerId },
      }),
      this.prisma.consumer.findUnique({
        where: { id: consumerId },
        select: { company_name: true },
      }),
      this.features.has(consumerId, FEATURE_KEYS.messagingSms),
      this.features.has(consumerId, FEATURE_KEYS.messagingEmail),
    ]);
    const shop = consumer?.company_name ?? 'Your shop';
    const resolved = await this.senders.resolve(
      consumerId,
      'T',
      undefined,
      this.config.smsProvider === 'mock'
        ? this.config.smsDefaultSenderId
        : null,
    );
    const masked = resolved.ok ? resolved.sender.masked : false;
    const lines = [
      { name: 'Red shirt', quantity: 2 },
      { name: 'Cap', quantity: 1 },
    ];
    return {
      ...toView(row),
      /** What the plan allows: a switch of an unavailable channel cannot be turned on */
      sms_available: hasSms,
      email_available: hasEmail,
      /** Example texts, so the screen can show the length and what each SMS costs (the same price quote as the invoice SMS) */
      samples: {
        cod_sms: await this.sample(
          consumerId,
          placedSms({
            shop,
            number: 'ON-1042',
            lines,
            total: 1850,
            payOnDelivery: 1850,
          }),
          masked,
        ),
        paid_sms: await this.sample(
          consumerId,
          paidSms({
            shop,
            number: 'ON-1042',
            amount: 1850,
            reference: 'bKash 9BC1D2E3F4',
            due: 0,
          }),
          masked,
        ),
      },
    };
  }

  async update(
    consumerId: number,
    userId: number | null,
    change: Partial<Record<OrderMessageSwitch, boolean>>,
  ) {
    // Switching a channel on needs its plan feature; switching it off is always allowed
    const wantsSms = SMS_SWITCHES.some((key) => change[key] === true);
    const wantsEmail = EMAIL_SWITCHES.some((key) => change[key] === true);
    if (
      wantsSms &&
      !(await this.features.has(consumerId, FEATURE_KEYS.messagingSms))
    ) {
      throw new BadRequestException("Your plan doesn't include SMS messaging.");
    }
    if (
      wantsEmail &&
      !(await this.features.has(consumerId, FEATURE_KEYS.messagingEmail))
    ) {
      throw new BadRequestException(
        "Your plan doesn't include email messaging.",
      );
    }
    const data = {
      ...(change.cod_sms === undefined ? {} : { cod_sms: change.cod_sms }),
      ...(change.cod_email === undefined
        ? {}
        : { cod_email: change.cod_email }),
      ...(change.paid_sms === undefined ? {} : { paid_sms: change.paid_sms }),
      ...(change.paid_email === undefined
        ? {}
        : { paid_email: change.paid_email }),
      updated_by_user_id: userId,
    };
    await this.prisma.storeMessageSetting.upsert({
      where: { consumer_id: consumerId },
      create: { consumer_id: consumerId, ...data },
      update: data,
    });
    await this.prisma.storeAuditLog.create({
      data: {
        consumer_id: consumerId,
        user_id: userId,
        action: 'settings.order_messages',
        entity: 'store_message_settings',
        entity_id: String(consumerId),
        diff: change,
      },
    });
    return this.view(consumerId);
  }
}
