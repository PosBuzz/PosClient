import { BadRequestException, Injectable } from '@nestjs/common';
import { InvoiceSettings, Prisma } from '@prisma/client';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { SmsSenderService } from '../sms/sms-sender.service';
import { UpdateInvoiceSettingsDto } from './invoice.dto';
import {
  DEFAULT_INVOICE_SETTINGS,
  EffectiveInvoiceSettings,
} from './invoice-rules';
import {
  DEFAULT_INVOICE_TEMPLATE,
  INVOICE_PLACEHOLDERS,
  INVOICE_TEMPLATE_MAX,
  validateInvoiceTemplate,
} from './invoice-template';
import { INVOICE_TOKEN_LENGTH } from './invoice-token';

const fromRow = (row: InvoiceSettings): EffectiveInvoiceSettings => ({
  enabled: row.enabled,
  channel: row.channel,
  excludeWalkIn: row.exclude_walk_in,
  disabledBranchIds: row.disabled_branch_ids,
  template: row.template,
  senderId: row.sender_id,
  sendOnReturn: row.send_on_return,
});

/** A link as long as a real one, for the screen's live segment and cost preview */
export const sampleInvoiceLink = (baseUrl: string) =>
  `${baseUrl}/i/${'x'.repeat(INVOICE_TOKEN_LENGTH)}`;

@Injectable()
export class InvoiceSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly senders: SmsSenderService,
  ) {}

  async effective(consumerId: number): Promise<EffectiveInvoiceSettings> {
    const row = await this.prisma.invoiceSettings.findUnique({
      where: { consumer_id: consumerId },
    });
    return row ? fromRow(row) : { ...DEFAULT_INVOICE_SETTINGS };
  }

  /** What the settings screen shows: the saved values, the default text, and a sample link of the real length */
  async view(consumerId: number) {
    const settings = await this.effective(consumerId);
    const [balance, branches] = await Promise.all([
      this.prisma.creditBalance.findUnique({
        where: {
          consumer_id_channel: { consumer_id: consumerId, channel: 'SMS' },
        },
        select: { balance_poisha: true },
      }),
      this.prisma.branch.findMany({
        where: { consumer_id: consumerId },
        select: { id: true, name: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    const hasBalance = (balance?.balance_poisha ?? 0) > 0;
    return {
      enabled: settings.enabled,
      // What "on by default" means right now, so the screen can say it plainly
      effective_enabled: settings.enabled ?? hasBalance,
      channel: settings.channel,
      exclude_walk_in: settings.excludeWalkIn,
      disabled_branch_ids: settings.disabledBranchIds,
      template: settings.template,
      default_template: DEFAULT_INVOICE_TEMPLATE,
      template_max_length: INVOICE_TEMPLATE_MAX,
      placeholders: [...INVOICE_PLACEHOLDERS],
      sender_id: settings.senderId,
      send_on_return: settings.sendOnReturn,
      sample_link: sampleInvoiceLink(this.config.invoiceBaseUrl),
      branches,
    };
  }

  async update(consumerId: number, dto: UpdateInvoiceSettingsDto) {
    const data: Prisma.InvoiceSettingsUncheckedUpdateInput = {};
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    if (dto.channel !== undefined) data.channel = dto.channel;
    if (dto.exclude_walk_in !== undefined) {
      data.exclude_walk_in = dto.exclude_walk_in;
    }
    if (dto.send_on_return !== undefined) {
      data.send_on_return = dto.send_on_return;
    }
    if (dto.template !== undefined) {
      data.template =
        dto.template === null || dto.template.trim() === ''
          ? null
          : validateInvoiceTemplate(dto.template);
    }
    if (dto.sender_id !== undefined) {
      if (dto.sender_id === null || dto.sender_id.trim() === '') {
        data.sender_id = null;
      } else {
        const resolved = await this.senders.resolve(
          consumerId,
          'T',
          dto.sender_id.trim(),
          null,
        );
        if (!resolved.ok) {
          throw new BadRequestException(
            'That sender ID is not assigned to your shop.',
          );
        }
        data.sender_id = resolved.sender.id;
      }
    }
    if (dto.disabled_branch_ids !== undefined) {
      const ids = [...new Set(dto.disabled_branch_ids)];
      const own = await this.prisma.branch.count({
        where: { consumer_id: consumerId, id: { in: ids } },
      });
      if (own !== ids.length) {
        throw new BadRequestException('One of the branches is not yours.');
      }
      data.disabled_branch_ids = ids;
    }
    await this.prisma.invoiceSettings.upsert({
      where: { consumer_id: consumerId },
      create: { consumer_id: consumerId, ...(data as object) },
      update: data,
    });
    return this.view(consumerId);
  }
}
