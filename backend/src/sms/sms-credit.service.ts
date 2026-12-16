import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreditChannel, CreditEntryKind, Prisma } from '@prisma/client';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { MAX_BALANCE_POISHA, formatTaka } from './sms-routes';

type Tx = Prisma.TransactionClient;
type BalanceRow = Prisma.CreditBalanceGetPayload<object>;

/** ৳100, the default low-balance alert (PLAN section 27.4 Q6) */
export const DEFAULT_THRESHOLD = 10_000;

export interface BalanceView {
  channel: CreditChannel;
  balancePoisha: number;
  reservedPoisha: number;
  lowBalanceThresholdPoisha: number;
  low: boolean;
}

export interface CreditInput {
  consumerId: number;
  /** Whole poisha. A top-up and free credit are positive; an adjustment may be negative. */
  amountPoisha: number;
  kind: Extract<CreditEntryKind, 'TOPUP' | 'ADJUSTMENT' | 'FREE_MONTHLY'>;
  /** Payment reference (bank, bKash, invoice number); required for a top-up */
  reference?: string | null;
  note?: string | null;
  actorAdminId?: number | null;
  /** A retry with the same key returns the first entry instead of crediting twice */
  idempotencyKey?: string;
  channel?: CreditChannel;
}

const SMS: CreditChannel = 'SMS';
const ledgerKey = (
  messageId: bigint,
  step: 'reserve' | 'confirm' | 'release',
) => `sms:${messageId}:${step}`;

/**
 * Shop credit (PLAN sections 20.3 and 22.2). The balance row is changed only by atomic conditional updates, and every
 * change writes one append-only `credit_ledger` row, so the ledger explains the balance: `balance = sum(delta)` and
 * `reserved = sum(reserved_delta)` (checked by `verifyLedger`, the nightly invariant, and INV-24).
 *
 * A message is paid in three steps: `reserve` (before sending; refuses when the balance is short, so there is no
 * overdraft: Q6 "stop at zero"), then `confirm` with the segments MiMSMS really billed, or `release` when MiMSMS rejects
 * it. An accepted message that is never delivered is not refunded: MiMSMS charges us on acceptance.
 */
@Injectable()
export class SmsCreditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  async balance(
    consumerId: number,
    channel: CreditChannel = SMS,
  ): Promise<BalanceView> {
    const row = await this.prisma.creditBalance.findUnique({
      where: { consumer_id_channel: { consumer_id: consumerId, channel } },
    });
    const balance = row?.balance_poisha ?? 0;
    const threshold = row?.low_balance_threshold_poisha ?? DEFAULT_THRESHOLD;
    return {
      channel,
      balancePoisha: balance,
      reservedPoisha: row?.reserved_poisha ?? 0,
      lowBalanceThresholdPoisha: threshold,
      low: balance < threshold,
    };
  }

  async setLowBalanceThreshold(
    consumerId: number,
    thresholdPoisha: number,
    channel: CreditChannel = SMS,
  ): Promise<BalanceView> {
    if (
      !Number.isInteger(thresholdPoisha) ||
      thresholdPoisha < 0 ||
      thresholdPoisha > MAX_BALANCE_POISHA
    ) {
      throw new BadRequestException(
        'The low-balance alert must be a whole number of poisha, 0 or more.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await this.ensureRow(tx, consumerId, channel);
      // Changing the alert re-arms it: it fires again at the next debit below the new level
      await tx.creditBalance.update({
        where: { consumer_id_channel: { consumer_id: consumerId, channel } },
        data: {
          low_balance_threshold_poisha: thresholdPoisha,
          low_balance_notified_at: null,
        },
      });
    });
    return this.balance(consumerId, channel);
  }

  /**
   * Adds (or, for an adjustment, removes) credit and writes the ledger row. A top-up needs a payment reference.
   * Returns `replayed: true` when the idempotency key was already used: nothing changes the second time.
   */
  async credit(input: CreditInput) {
    const channel = input.channel ?? SMS;
    const { amountPoisha, kind } = input;
    if (!Number.isInteger(amountPoisha) || amountPoisha === 0) {
      throw new BadRequestException(
        'The amount must be a whole number of poisha, not zero.',
      );
    }
    if (kind !== 'ADJUSTMENT' && amountPoisha < 0) {
      throw new BadRequestException(
        'Only an adjustment can take credit away; a top-up must be positive.',
      );
    }
    if (kind === 'TOPUP' && !input.reference?.trim()) {
      throw new BadRequestException(
        'A top-up needs a payment reference (bank, bKash or invoice number).',
      );
    }
    if (Math.abs(amountPoisha) > MAX_BALANCE_POISHA) {
      throw new BadRequestException('That amount is too large.');
    }
    const consumer = await this.prisma.consumer.findUnique({
      where: { id: input.consumerId },
      select: { id: true },
    });
    if (!consumer) throw new NotFoundException('Shop not found.');

    if (input.idempotencyKey) {
      const existing = await this.prisma.creditLedger.findUnique({
        where: { idempotency_key: input.idempotencyKey },
      });
      if (existing) return { entry: existing, replayed: true };
    }
    const entry = await this.prisma.$transaction(async (tx) => {
      await this.ensureRow(tx, input.consumerId, channel);
      const changed = await tx.creditBalance.updateMany({
        where: {
          consumer_id: input.consumerId,
          channel,
          // A credit may not push the balance past the column's range; a debit may not take it below zero
          balance_poisha:
            amountPoisha > 0
              ? { lte: MAX_BALANCE_POISHA - amountPoisha }
              : { gte: -amountPoisha },
        },
        data: { balance_poisha: { increment: amountPoisha } },
      });
      if (!changed.count) {
        throw new BadRequestException(
          amountPoisha > 0
            ? 'The balance would be above the largest amount a shop can hold.'
            : 'The balance would go below zero; take away no more than the shop has.',
        );
      }
      const row = await this.row(tx, input.consumerId, channel);
      const created = await tx.creditLedger.create({
        data: {
          consumer_id: input.consumerId,
          channel,
          kind,
          delta_poisha: amountPoisha,
          balance_after_poisha: row.balance_poisha,
          reference: input.reference?.trim() || null,
          note: input.note?.trim() || null,
          actor_admin_id: input.actorAdminId ?? null,
          idempotency_key: input.idempotencyKey ?? null,
        },
      });
      if (input.actorAdminId) {
        await tx.smsAdminAudit.create({
          data: {
            actor_admin_id: input.actorAdminId,
            action: `credit.${kind.toLowerCase()}`,
            consumer_id: input.consumerId,
            details: {
              amount_poisha: amountPoisha,
              reference: input.reference ?? null,
              note: input.note ?? null,
              ledger_id: String(created.id),
            },
          },
        });
      }
      if (amountPoisha > 0) await this.rearmLowBalance(tx, row);
      else await this.fireLowBalance(tx, row);
      return created;
    });
    return { entry, replayed: false };
  }

  /**
   * Holds `amountPoisha` for a message. Returns false when the balance is short (nothing changes). Call it inside the
   * transaction that creates the message, so a message and its reservation exist together or not at all.
   */
  async reserve(
    tx: Tx,
    p: {
      consumerId: number;
      messageId: bigint;
      amountPoisha: number;
      channel?: CreditChannel;
    },
  ): Promise<boolean> {
    const channel = p.channel ?? SMS;
    await this.ensureRow(tx, p.consumerId, channel);
    // The one atomic conditional update of PLAN section 20.3: it succeeds only while the balance covers the amount
    const changed = await tx.creditBalance.updateMany({
      where: {
        consumer_id: p.consumerId,
        channel,
        balance_poisha: { gte: p.amountPoisha },
      },
      data: {
        balance_poisha: { decrement: p.amountPoisha },
        reserved_poisha: { increment: p.amountPoisha },
      },
    });
    if (!changed.count) return false;
    const row = await this.row(tx, p.consumerId, channel);
    await tx.creditLedger.create({
      data: {
        consumer_id: p.consumerId,
        channel,
        kind: 'RESERVE',
        delta_poisha: -p.amountPoisha,
        reserved_delta_poisha: p.amountPoisha,
        balance_after_poisha: row.balance_poisha,
        sms_message_id: p.messageId,
        idempotency_key: ledgerKey(p.messageId, 'reserve'),
      },
    });
    await this.fireLowBalance(tx, row);
    return true;
  }

  /**
   * Settles a reservation with what MiMSMS really billed (`sms_Count` × unit price). Less than reserved: the difference
   * goes back. More than reserved (our estimate was low): the extra is taken from the balance, but never below zero;
   * a part the balance cannot cover is returned as `shortfallPoisha`, not recorded as a negative balance.
   */
  async confirm(
    tx: Tx,
    p: {
      consumerId: number;
      messageId: bigint;
      reservedPoisha: number;
      actualPoisha: number;
      channel?: CreditChannel;
    },
  ): Promise<{ chargedPoisha: number; shortfallPoisha: number }> {
    const channel = p.channel ?? SMS;
    const current = await this.lockRow(tx, p.consumerId, channel);
    const charged = Math.min(
      p.actualPoisha,
      p.reservedPoisha + current.balance_poisha,
    );
    const delta = p.reservedPoisha - charged;
    await tx.creditBalance.update({
      where: { consumer_id_channel: { consumer_id: p.consumerId, channel } },
      data: {
        balance_poisha: { increment: delta },
        reserved_poisha: { decrement: p.reservedPoisha },
      },
    });
    const row = await this.row(tx, p.consumerId, channel);
    await tx.creditLedger.create({
      data: {
        consumer_id: p.consumerId,
        channel,
        kind: 'CONFIRM',
        delta_poisha: delta,
        reserved_delta_poisha: -p.reservedPoisha,
        balance_after_poisha: row.balance_poisha,
        sms_message_id: p.messageId,
        note:
          charged < p.actualPoisha
            ? `Charged ${formatTaka(charged)} of ${formatTaka(p.actualPoisha)}: the balance could not cover the rest`
            : null,
        idempotency_key: ledgerKey(p.messageId, 'confirm'),
      },
    });
    if (delta < 0) await this.fireLowBalance(tx, row);
    else await this.rearmLowBalance(tx, row);
    return {
      chargedPoisha: charged,
      shortfallPoisha: p.actualPoisha - charged,
    };
  }

  /** Gives a reservation back in full: the message was rejected or never sent */
  async release(
    tx: Tx,
    p: {
      consumerId: number;
      messageId: bigint;
      reservedPoisha: number;
      channel?: CreditChannel;
    },
  ): Promise<void> {
    const channel = p.channel ?? SMS;
    await this.lockRow(tx, p.consumerId, channel);
    await tx.creditBalance.update({
      where: { consumer_id_channel: { consumer_id: p.consumerId, channel } },
      data: {
        balance_poisha: { increment: p.reservedPoisha },
        reserved_poisha: { decrement: p.reservedPoisha },
      },
    });
    const row = await this.row(tx, p.consumerId, channel);
    await tx.creditLedger.create({
      data: {
        consumer_id: p.consumerId,
        channel,
        kind: 'RELEASE',
        delta_poisha: p.reservedPoisha,
        reserved_delta_poisha: -p.reservedPoisha,
        balance_after_poisha: row.balance_poisha,
        sms_message_id: p.messageId,
        idempotency_key: ledgerKey(p.messageId, 'release'),
      },
    });
    await this.rearmLowBalance(tx, row);
  }

  /**
   * Takes a one-off fee (the masking setup fee) from the balance. Returns false when the balance is short (nothing
   * changes): fees stop at zero like messages do. Call it inside the transaction of the change it pays for.
   */
  async chargeFee(
    tx: Tx,
    p: {
      consumerId: number;
      amountPoisha: number;
      note: string;
      idempotencyKey: string;
      channel?: CreditChannel;
    },
  ): Promise<boolean> {
    const channel = p.channel ?? SMS;
    await this.ensureRow(tx, p.consumerId, channel);
    const changed = await tx.creditBalance.updateMany({
      where: {
        consumer_id: p.consumerId,
        channel,
        balance_poisha: { gte: p.amountPoisha },
      },
      data: { balance_poisha: { decrement: p.amountPoisha } },
    });
    if (!changed.count) return false;
    const row = await this.row(tx, p.consumerId, channel);
    await tx.creditLedger.create({
      data: {
        consumer_id: p.consumerId,
        channel,
        kind: 'FEE',
        delta_poisha: -p.amountPoisha,
        balance_after_poisha: row.balance_poisha,
        note: p.note,
        idempotency_key: p.idempotencyKey,
      },
    });
    await this.fireLowBalance(tx, row);
    return true;
  }

  /** Gives a fee back in full (a rejected or cancelled request). The unique key makes a second refund fail instead of paying twice. */
  async refundFee(
    tx: Tx,
    p: {
      consumerId: number;
      amountPoisha: number;
      note: string;
      idempotencyKey: string;
      channel?: CreditChannel;
    },
  ): Promise<void> {
    const channel = p.channel ?? SMS;
    await this.lockRow(tx, p.consumerId, channel);
    await tx.creditBalance.update({
      where: { consumer_id_channel: { consumer_id: p.consumerId, channel } },
      data: { balance_poisha: { increment: p.amountPoisha } },
    });
    const row = await this.row(tx, p.consumerId, channel);
    await tx.creditLedger.create({
      data: {
        consumer_id: p.consumerId,
        channel,
        kind: 'FEE_REFUND',
        delta_poisha: p.amountPoisha,
        balance_after_poisha: row.balance_poisha,
        note: p.note,
        idempotency_key: p.idempotencyKey,
      },
    });
    await this.rearmLowBalance(tx, row);
  }

  /** The shop's statement, newest first; pass the last id of the previous page as `before` (keyset, never OFFSET) */
  async statement(
    consumerId: number,
    options: { before?: bigint; take?: number; channel?: CreditChannel } = {},
  ) {
    const take = Math.min(Math.max(options.take ?? 50, 1), 200);
    const rows = await this.prisma.creditLedger.findMany({
      where: {
        consumer_id: consumerId,
        channel: options.channel ?? SMS,
        ...(options.before === undefined ? {} : { id: { lt: options.before } }),
      },
      orderBy: { id: 'desc' },
      take: take + 1,
    });
    const page = rows.slice(0, take);
    return {
      entries: page.map((row) => ({
        id: String(row.id),
        kind: row.kind,
        deltaPoisha: row.delta_poisha,
        balanceAfterPoisha: row.balance_after_poisha,
        reference: row.reference,
        note: row.note,
        messageId:
          row.sms_message_id === null ? null : String(row.sms_message_id),
        createdAt: row.created_at,
      })),
      nextBefore: rows.length > take ? String(page[page.length - 1].id) : null,
    };
  }

  /**
   * The nightly invariant of PLAN section 20.3: for every balance row, the ledger's deltas add up to the balance and
   * the reserved amount. Returns the rows that disagree (an empty list is healthy). Pass a shop to check only it.
   */
  async verifyLedger(consumerId?: number) {
    const only = consumerId ?? null;
    return this.prisma.$queryRaw<
      {
        consumer_id: number;
        channel: string;
        balance_poisha: number;
        ledger_balance: number;
        reserved_poisha: number;
        ledger_reserved: number;
      }[]
    >`
      SELECT b.consumer_id, b.channel::text AS channel, b.balance_poisha, b.reserved_poisha,
             COALESCE(SUM(l.delta_poisha), 0)::int AS ledger_balance,
             COALESCE(SUM(l.reserved_delta_poisha), 0)::int AS ledger_reserved
      FROM credit_balances b
      LEFT JOIN credit_ledger l ON l.consumer_id = b.consumer_id AND l.channel = b.channel
      WHERE (${only}::int IS NULL OR b.consumer_id = ${only}::int)
      GROUP BY b.id
      HAVING b.balance_poisha <> COALESCE(SUM(l.delta_poisha), 0)
          OR b.reserved_poisha <> COALESCE(SUM(l.reserved_delta_poisha), 0)`;
  }

  private async ensureRow(
    tx: Tx,
    consumerId: number,
    channel: CreditChannel,
  ): Promise<void> {
    await tx.creditBalance.createMany({
      data: [{ consumer_id: consumerId, channel }],
      skipDuplicates: true,
    });
  }

  private row(
    tx: Tx,
    consumerId: number,
    channel: CreditChannel,
  ): Promise<BalanceRow> {
    return tx.creditBalance.findUniqueOrThrow({
      where: { consumer_id_channel: { consumer_id: consumerId, channel } },
    });
  }

  /** Reads the balance row with a row lock, so the amounts computed from it cannot change under us */
  private async lockRow(tx: Tx, consumerId: number, channel: CreditChannel) {
    const rows = await tx.$queryRaw<{ balance_poisha: number }[]>`
      SELECT balance_poisha FROM credit_balances
      WHERE consumer_id = ${consumerId} AND channel = ${channel}::"CreditChannel" FOR UPDATE`;
    if (!rows.length) {
      throw new NotFoundException('This shop has no credit balance yet.');
    }
    return rows[0];
  }

  /** Fires the low-balance event once when the balance falls below the threshold */
  private async fireLowBalance(tx: Tx, row: BalanceRow): Promise<void> {
    if (
      row.balance_poisha >= row.low_balance_threshold_poisha ||
      row.low_balance_notified_at
    ) {
      return;
    }
    const now = new Date();
    const claimed = await tx.creditBalance.updateMany({
      where: { id: row.id, low_balance_notified_at: null },
      data: { low_balance_notified_at: now },
    });
    if (!claimed.count) return;
    await this.outbox.record(tx, {
      consumerId: row.consumer_id,
      type: 'sms.balance_low',
      aggregateId: row.id,
      payload: {
        channel: row.channel,
        balance_poisha: row.balance_poisha,
        threshold_poisha: row.low_balance_threshold_poisha,
      },
      idempotencyKey: `sms.balance_low:${row.consumer_id}:${row.channel}:${now.getTime()}`,
    });
  }

  /** A balance back at or above the threshold arms the alert again */
  private async rearmLowBalance(tx: Tx, row: BalanceRow): Promise<void> {
    if (
      row.low_balance_notified_at &&
      row.balance_poisha >= row.low_balance_threshold_poisha
    ) {
      await tx.creditBalance.update({
        where: { id: row.id },
        data: { low_balance_notified_at: null },
      });
    }
  }
}
